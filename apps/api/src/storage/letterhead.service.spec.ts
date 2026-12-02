import { toLetterhead } from "./letterhead.service";

const org = { name: "MOROZ TOBACCO", address: "12 Samora Machel Ave", phone: "+263 77 000 0001", email: "office@moroz.test", taxNo: "10012345", registrationNo: "REG-77" };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

describe("toLetterhead", () => {
  it("carries the company profile", () => {
    expect(toLetterhead(org, null)).toEqual({ ...org, logo: null });
  });

  it("takes the logo's type from its bytes", () => {
    expect(toLetterhead(org, PNG).logo).toEqual({ data: PNG, format: "png" });
    expect(toLetterhead(org, JPEG).logo).toEqual({ data: JPEG, format: "jpg" });
  });

  it("prints no logo for a file that is not a PNG or JPEG", () => {
    expect(toLetterhead(org, Buffer.from("<svg></svg>")).logo).toBeNull();
    expect(toLetterhead(org, Buffer.alloc(0)).logo).toBeNull();
  });

  it("keeps the parts that are not filled in as nulls, for the layout to leave out", () => {
    const bare = toLetterhead({ name: "KT", address: null, phone: null, email: null, taxNo: null, registrationNo: null }, null);
    expect(bare).toMatchObject({ name: "KT", address: null, taxNo: null, logo: null });
  });
});
