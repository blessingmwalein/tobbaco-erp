import { Inject, Injectable } from "@nestjs/common";
import { detectLogoType } from "@tobacco/validation";
import type { Letterhead } from "../common/export";
import type { BuyerPrincipal } from "../common/principal";
import { PrismaService } from "../database/prisma.service";
import { DocumentsService } from "./documents.service";

/** What the company profile holds that the letterhead prints. */
export interface LetterheadSource {
  name: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  taxNo: string | null;
  registrationNo: string | null;
}

/** Profile + logo bytes -> letterhead. The logo's type comes from its bytes; an unrecognised file is simply not printed. */
export function toLetterhead(org: LetterheadSource, logoBytes: Buffer | null): Letterhead {
  const format = logoBytes ? detectLogoType(logoBytes) : null;
  return {
    name: org.name,
    address: org.address,
    phone: org.phone,
    email: org.email,
    taxNo: org.taxNo,
    registrationNo: org.registrationNo,
    logo: logoBytes && format ? { data: logoBytes, format } : null,
  };
}

/**
 * The letterhead of the signed-in company (name, address, contact, tax number, logo) for reports, dispatch notes and labels.
 * Never fails a report: a missing or unreadable logo gives a text-only letterhead.
 */
@Injectable()
export class LetterheadService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(DocumentsService) private readonly documents: DocumentsService,
  ) {}

  async forBuyer(actor: BuyerPrincipal): Promise<Letterhead> {
    const org = await this.prisma.buyerOrganisation.findUnique({
      where: { id: actor.organisationId },
      select: { name: true, address: true, phone: true, email: true, taxNo: true, registrationNo: true, logoDocumentId: true },
    });
    if (!org) return { name: actor.organisationName };
    let logo: Buffer | null = null;
    if (org.logoDocumentId) {
      try {
        logo = (await this.documents.read(org.logoDocumentId, actor)).data;
      } catch {
        logo = null; // the file is gone or unreadable: print the text letterhead
      }
    }
    return toLetterhead(org, logo);
  }
}
