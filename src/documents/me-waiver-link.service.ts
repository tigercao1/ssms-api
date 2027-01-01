import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { SeasonsService } from '../seasons/seasons.service';
import type { OnboardingLockReason } from './documents.types';
import { FormAdminRepository } from './form-admin.repository';
import { MeDocumentsService } from './me-documents.service';

export const WAIVER_LINK_PENDING =
  'Your profile is being reviewed; your waiver link opens once an admin approves you';
export const WAIVER_LINK_REJECTED =
  'Your profile was not approved, so your waiver link is not available';
export const WAIVER_LINK_DEACTIVATED =
  'Your account is inactive, so your waiver link is not available';
export const WAIVER_LINK_ONBOARDING_INCOMPLETE =
  'Finish your onboarding documents and membership cards to open your waiver link';
export const WAIVER_LINK_NOT_CREATED =
  'This waiver link has not been opened yet';

const LOCK_MESSAGES: Record<OnboardingLockReason, string> = {
  pending_approval: WAIVER_LINK_PENDING,
  rejected: WAIVER_LINK_REJECTED,
  deactivated: WAIVER_LINK_DEACTIVATED,
  onboarding_incomplete: WAIVER_LINK_ONBOARDING_INCOMPLETE,
};

/** `GET /me/students/waiver-link`: the opaque code for the caller's personal waiver link. */
export interface WaiverLink {
  code: string;
}

@Injectable()
export class MeWaiverLinkService {
  constructor(
    private readonly me: MeDocumentsService,
    private readonly seasons: SeasonsService,
    private readonly forms: FormAdminRepository,
  ) {}

  async waiverLink(authUserId: string, create = true): Promise<WaiverLink> {
    const instructor = await this.me.instructorFor(authUserId);
    const reason = await this.me.onboardingLockFor(
      instructor,
      this.seasons.today(),
    );
    if (reason) {
      throw new ForbiddenException({ message: LOCK_MESSAGES[reason], reason });
    }
    if (create) {
      return { code: await this.forms.instructorWaiverCode(instructor.id) };
    }
    const code = await this.forms.existingInstructorWaiverCode(instructor.id);
    if (code === null) {
      throw new NotFoundException({
        message: WAIVER_LINK_NOT_CREATED,
        reason: 'not_created',
      });
    }
    return { code };
  }
}
