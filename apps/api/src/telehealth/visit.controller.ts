import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { z } from "zod";
import { Public } from "../common/decorators.js";
import { ZodPipe } from "../common/zod-pipe.js";
import { TelehealthService } from "./telehealth.service.js";

const TokenBody = z.object({ token: z.string().min(20).max(64) });
const VerifyBody = TokenBody.extend({
  birthDate: z.iso.date(),
  locationState: z.string().trim().length(2).toUpperCase(),
  consent: z.boolean(),
  transcriptionConsent: z.boolean().default(false),
});

/**
 * Patient-facing visit check-in. Public (no account needed), so the token travels in the body and
 * the link carries it in the URL fragment, which browsers never send to servers or logs.
 */
@Controller("visit")
@Public()
export class VisitController {
  constructor(private readonly telehealth: TelehealthService) {}

  @Post("preview")
  @HttpCode(200)
  preview(@Body(new ZodPipe(TokenBody)) body: z.infer<typeof TokenBody>) {
    return this.telehealth.preview(body.token);
  }

  @Post("verify")
  @HttpCode(200)
  verify(@Body(new ZodPipe(VerifyBody)) body: z.infer<typeof VerifyBody>) {
    return this.telehealth.verify(body);
  }
}
