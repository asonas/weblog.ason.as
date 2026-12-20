variable "aws_region" {
  description = "AWS Region for production resources."
  type        = string
  default     = "ap-northeast-1"
}

variable "webmention_receiver_enabled" {
  description = "Accept new Webmention notifications at the public receiver."
  type        = bool
  default     = false
}

variable "webmention_verification_enabled" {
  description = "Consume queued Webmention verification and delivery jobs."
  type        = bool
  default     = false
}

variable "webmention_sender_enabled" {
  description = "Send Webmentions for first draft publications and explicitly requested new links."
  type        = bool
  default     = true
}

variable "inbox_alert_email" {
  description = "Optional email address subscribed to inbox synchronization alerts."
  type        = string
  default     = ""
}

variable "investigation_user_id" {
  description = "IAM Identity Center user ID assigned to the production investigation permission set."
  type        = string
  default     = "d734aa48-2061-7033-1975-6f7a24768890"
}
