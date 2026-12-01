import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ConnectionMapping } from './connection-mapping.service';
import { SurveillanceGateway } from './surveillance.gateway';
import { SurveillanceNegotiateController } from './surveillance-negotiate.controller';

@Global()
@Module({
  imports: [AuthModule],
  controllers: [SurveillanceNegotiateController],
  providers: [ConnectionMapping, SurveillanceGateway],
  exports: [ConnectionMapping, SurveillanceGateway],
})
export class SurveillanceModule {}
