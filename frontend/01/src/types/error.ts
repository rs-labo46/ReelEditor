export type ErrorBody = {
  code: string;
  message: string;
  request_id?: string;
};

export type ClientErrorCode =
  | "NETWORK_ERROR"
  | "TIMEOUT"
  | "INVALID_RESPONSE"
  | "CANCELED"
  | "UNSUPPORTED_BROWSER"
  | "SESSION_CHANGED"
  | "AUTH_REQUIRED"
  | "INVALID_INPUT"
  | "REQUEST_FAILED";

export type ErrorInfo =
  | { kind: "HTTP_ERROR"; status: number; code: string; requestId?: string }
  | { kind: ClientErrorCode };
