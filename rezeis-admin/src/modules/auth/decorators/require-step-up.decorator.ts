import { SetMetadata } from '@nestjs/common';

/**
 * Marks a route whose handler needs a fresh factor (password or TOTP) beyond the
 * bearer token itself — the panel's equivalent of the cabinet's
 * `requireFreshSession`.
 *
 * Read by `StepUpGuard` with `getAllAndOverride` over [handler, class], so it can
 * be put on one handler or on a whole controller. The guard also has to be in
 * that controller's `@UseGuards(...)` list: this decorator is metadata, not a
 * global switch.
 */
export const REQUIRE_STEP_UP_KEY = 'require_step_up';

export const RequireStepUp = (): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRE_STEP_UP_KEY, true);
