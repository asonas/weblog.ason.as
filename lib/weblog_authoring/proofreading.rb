# frozen_string_literal: true

require "json"
require "open3"
require "aws-sdk-lambda"

module WeblogAuthoring
  class Proofreading
    class Unavailable < StandardError; end

    # The time limit matches the production Lambda in infra/production/proofreading.tf.
    def initialize(lambda_client: nil, function_name: nil,
      command: ["node", File.expand_path("../../lambda/proofreading/local.mjs", __dir__)], time_limit: 20)
      @lambda_client = lambda_client
      @function_name = function_name
      @command = command
      @time_limit = time_limit
    end

    def call(text)
      unless text.is_a?(String) && text.bytesize <= 1_000_000
        raise ArgumentError, "校正する本文は UTF-8 で 1 MB 以下の文字列にしてください"
      end
      payload = JSON.generate("text" => text)
      client = @lambda_client.respond_to?(:call) ? @lambda_client.call : @lambda_client
      if client
        response = client.invoke(function_name: @function_name, invocation_type: "RequestResponse", payload:)
        raise Unavailable, "文章を確認できませんでした" if response.function_error
        JSON.parse(response.payload.read)
      else
        output, status = local_result(payload)
        raise Unavailable, "文章を確認できませんでした" unless status.success?
        JSON.parse(output)
      end
    rescue Aws::Lambda::Errors::ServiceError, JSON::ParserError, Errno::ENOENT
      raise Unavailable, "文章を確認できませんでした"
    end

    private

    def local_result(payload)
      Open3.popen2(*@command, err: File::NULL) do |stdin, stdout, process|
        writer = reader = nil
        begin
          writer = Thread.new do
            Thread.current.report_on_exception = false
            begin
              stdin.write(payload)
            rescue Errno::EPIPE
              nil
            ensure
              stdin.close
            end
          end
          reader = Thread.new do
            Thread.current.report_on_exception = false
            stdout.read
          end
          finished = process.join(@time_limit)
        ensure
          unless process.join(0)
            begin
              Process.kill("KILL", process.pid)
            rescue Errno::ESRCH
              nil
            end
          end
          writer&.join
          reader&.join
        end
        raise Unavailable, "文章を確認できませんでした" unless finished
        [reader.value, process.value]
      end
    end
  end
end
