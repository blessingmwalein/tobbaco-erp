import { Inject, Injectable } from "@nestjs/common";
import { detectLogoType, MAX_LOGO_BYTES, type LogoUploadInput } from "@tobacco/validation";
import { AppError } from "../../common/app-error";
import type { RequestMeta } from "../../common/decorators";
import type { BuyerPrincipal } from "../../common/principal";
import { PrismaService } from "../../database/prisma.service";
import { DocumentsService } from "../../storage/documents.service";
import { AuditService } from "../audit/audit.service";

const MIME = { png: "image/png", jpg: "image/jpeg" } as const;

/**
 * The company logo printed on the letterhead of reports and documents. The file is stored as a LOGO document of the company; the
 * organisation points at the current one. What the file really is comes from its bytes (PNG or JPEG), never from its name.
 */
@Injectable()
export class CompanyLogoService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(DocumentsService) private readonly documents: DocumentsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async set(actor: BuyerPrincipal, input: LogoUploadInput, meta: RequestMeta): Promise<{ hasLogo: true }> {
    const data = Buffer.from(input.dataBase64, "base64");
    if (data.length === 0) throw AppError.unprocessable("INVALID_LOGO", "The file is empty");
    if (data.length > MAX_LOGO_BYTES) throw AppError.unprocessable("LOGO_TOO_LARGE", "The logo must be smaller than 1 MB");
    const type = detectLogoType(data);
    if (!type) throw AppError.unprocessable("INVALID_LOGO", "Use a PNG or JPEG image");
    const document = await this.documents.store({ organisationId: actor.organisationId, kind: "LOGO", filename: input.filename, mimeType: MIME[type], data, principal: actor });
    await this.prisma.buyerOrganisation.update({ where: { id: actor.organisationId }, data: { logoDocumentId: document.id } });
    await this.audit.record(undefined, actor, { action: "buyer.company.logo.set", entityType: "BuyerOrganisation", entityId: actor.organisationId, next: { documentId: document.id, filename: input.filename, sizeBytes: data.length }, organisationId: actor.organisationId }, meta);
    return { hasLogo: true };
  }

  /** The current logo's bytes, or 404 when the company has none. */
  async get(actor: BuyerPrincipal): Promise<{ data: Buffer; mimeType: string; filename: string }> {
    const org = await this.prisma.buyerOrganisation.findUnique({ where: { id: actor.organisationId }, select: { logoDocumentId: true } });
    if (!org?.logoDocumentId) throw AppError.notFound("Company logo");
    const { document, data } = await this.documents.read(org.logoDocumentId, actor);
    return { data, mimeType: document.mimeType, filename: document.filename };
  }

  async remove(actor: BuyerPrincipal, meta: RequestMeta): Promise<{ hasLogo: false }> {
    const org = await this.prisma.buyerOrganisation.findUnique({ where: { id: actor.organisationId }, select: { logoDocumentId: true } });
    if (!org?.logoDocumentId) return { hasLogo: false };
    await this.prisma.buyerOrganisation.update({ where: { id: actor.organisationId }, data: { logoDocumentId: null } });
    await this.audit.record(undefined, actor, { action: "buyer.company.logo.removed", entityType: "BuyerOrganisation", entityId: actor.organisationId, previous: { documentId: org.logoDocumentId }, organisationId: actor.organisationId }, meta);
    return { hasLogo: false };
  }
}
