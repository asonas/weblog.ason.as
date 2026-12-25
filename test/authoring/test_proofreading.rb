# frozen_string_literal: true

require_relative "../test_helper"
require_relative "../../lib/weblog_authoring/proofreading"
require "tmpdir"

class ProofreadingTest < Minitest::Test
  def test_local_node_process_returns_real_textlint_findings
    result = WeblogAuthoring::Proofreading.new.call("見れる。")
    assert_equal "no-dropping-the-ra", result.fetch("messages").fetch(0).fetch("ruleId")
    assert_equal [1, 2], result.fetch("messages").fetch(0).fetch("range")
  end

  def test_lambda_failure_is_reported_as_unavailable
    client = Aws::Lambda::Client.new(stub_responses: true)
    client.stub_responses(:invoke, function_error: "Unhandled", payload: "{}")
    service = WeblogAuthoring::Proofreading.new(lambda_client: client, function_name: "proofreading")
    assert_raises(WeblogAuthoring::Proofreading::Unavailable) { service.call("本文。") }
  end

  def test_local_timeout_kills_and_reaps_child_while_stdin_is_blocked
    Dir.mktmpdir do |directory|
      pid_path = File.join(directory, "child.pid")
      command = ["sh", "-c", 'echo $$ > "$1"; exec sleep 60', "proofreading", pid_path]
      service = WeblogAuthoring::Proofreading.new(command: command, time_limit: 1)

      error = assert_raises(WeblogAuthoring::Proofreading::Unavailable) { service.call("a" * 200_000) }
      assert_equal "文章を確認できませんでした", error.message
      pid = Integer(File.read(pid_path))
      assert_raises(Errno::ESRCH) { Process.kill(0, pid) }
    end
  end

  def test_local_process_drains_large_stdout
    script = 'STDIN.read; STDOUT.write(%({"text":") + "a" * 2_000_000 + %("}))'
    service = WeblogAuthoring::Proofreading.new(command: [RbConfig.ruby, "-e", script])
    assert_equal "a" * 2_000_000, service.call("本文。").fetch("text")
  end

  def test_local_process_exiting_without_reading_stdin_is_unavailable
    service = WeblogAuthoring::Proofreading.new(command: [RbConfig.ruby, "-e", "exit 1"])
    error = assert_raises(WeblogAuthoring::Proofreading::Unavailable) { service.call("a" * 200_000) }
    assert_equal "文章を確認できませんでした", error.message
  end
end
