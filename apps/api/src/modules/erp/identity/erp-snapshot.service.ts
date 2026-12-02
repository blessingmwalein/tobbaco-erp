import { Inject, Injectable } from "@nestjs/common";
import type { ErpAdminSnapshot, ErpMeDto } from "@tobacco/shared";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService } from "../../../database/prisma.service";
import { STAFF_INCLUDE, toAppUser } from "../erp-dto";
import { notFoundText } from "../common/erp-error";
import { ErpReferenceService } from "../reference/erp-reference.service";
import { ErpSettingsService } from "../settings/erp-settings.service";
import { ErpRolesService } from "./erp-roles.service";
import { ErpUsersService } from "./erp-users.service";

/** The signed-in user and the Administration snapshot (also what the web's mock bridge hydrates from). */
@Injectable()
export class ErpSnapshotService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ErpUsersService) private readonly users: ErpUsersService,
    @Inject(ErpRolesService) private readonly roles: ErpRolesService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
    @Inject(ErpReferenceService) private readonly reference: ErpReferenceService,
  ) {}

  async me(principal: StaffPrincipal): Promise<ErpMeDto> {
    const row = await this.prisma.staffUser.findUnique({ where: { id: principal.id }, include: STAFF_INCLUDE });
    if (!row) throw notFoundText("User not found");
    return { user: toAppUser(row), permissions: [...principal.permissions].sort(), context: await this.settings.context(principal) };
  }

  async snapshot(principal: StaffPrincipal): Promise<ErpAdminSnapshot> {
    const canAdministerUsers = principal.permissions.has("admin.users");
    const [me, users, roles, settings, settingsMeta, seasons, sellingPoints, baleLocations, timbGrades, buyers, warehouses] = await Promise.all([
      this.me(principal),
      canAdministerUsers ? this.users.list() : this.users.directory(),
      this.roles.list(),
      this.settings.forPrincipal(principal),
      this.settings.listWithMeta(principal),
      this.reference.seasons(),
      this.reference.sellingPoints(),
      this.reference.baleLocations(),
      this.reference.timbGrades(),
      this.reference.buyers(),
      this.reference.warehouses(),
    ]);
    // A directory entry for the caller is replaced by their full record (the mock layer resolves the actor from `users`).
    const merged = canAdministerUsers ? users : users.map((u) => (u.id === me.user.id ? me.user : u));
    return { me, users: merged, roles, settings, settingsMeta, seasons, sellingPoints, baleLocations, timbGrades, buyers, warehouses };
  }
}
