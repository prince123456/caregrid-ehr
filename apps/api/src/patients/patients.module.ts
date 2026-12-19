import { Module } from "@nestjs/common";
import { AccessModule } from "../access/access.module.js";
import { PatientsController } from "./patients.controller.js";

@Module({ imports: [AccessModule], controllers: [PatientsController] })
export class PatientsModule {}
