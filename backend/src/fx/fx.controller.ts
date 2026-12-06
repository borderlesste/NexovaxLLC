import { Controller, Get, Header } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/auth';
import { cached } from '../common/single-flight';
import { FxRatesService } from './fx-rates.service';

@ApiTags('fx')
@Public()
@Controller('fx')
export class FxController {
  constructor(private readonly fx: FxRatesService) {}

  /** Daily rates for showing prices in the buyer's local currency (payments stay in the marketplace currency). */
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get('display')
  @Header('Cache-Control', 'public, max-age=300')
  display() {
    return cached('fx:display', 60_000, () => this.fx.display(), { staleOnError: true });
  }
}
