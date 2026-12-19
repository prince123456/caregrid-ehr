import { ForbiddenException, UnauthorizedException } from "@nestjs/common";

export class AccessDeniedError extends ForbiddenException {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super({ code, message, ...details });
  }
}

export class AuthRequiredError extends UnauthorizedException {
  constructor(
    readonly code: string,
    message = "Authentication required",
  ) {
    super({ code, message });
  }
}
