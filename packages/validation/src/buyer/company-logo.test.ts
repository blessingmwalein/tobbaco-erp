import { describe, expect, it } from "vitest";
import { companyProfileSchema, detectLogoType, logoUploadSchema, MAX_LOGO_BYTES } from "./buyer-admin";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

describe("detectLogoType", () => {
  it("recognises PNG and JPEG by their signature", () => {
    expect(detectLogoType(PNG)).toBe("png");
    expect(detectLogoType(JPEG)).toBe("jpg");
  });

  it("refuses everything else, whatever the file is called", () => {
    expect(detectLogoType(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))).toBeNull(); // SVG can carry scripts
    expect(detectLogoType(new TextEncoder().encode("GIF89a......"))).toBeNull();
    expect(detectLogoType(new TextEncoder().encode("%PDF-1.7 ....."))).toBeNull();
    expect(detectLogoType(new Uint8Array())).toBeNull();
    expect(detectLogoType(PNG.slice(0, 8))).toBeNull(); // a signature with nothing after it is not an image
    expect(detectLogoType(Uint8Array.from([0xff, 0xd8]))).toBeNull();
  });
});

describe("logoUploadSchema", () => {
  it("needs a file name and the file", () => {
    expect(logoUploadSchema.safeParse({ filename: "logo.png", dataBase64: "AAAA" }).success).toBe(true);
    expect(logoUploadSchema.safeParse({ filename: "", dataBase64: "AAAA" }).success).toBe(false);
    expect(logoUploadSchema.safeParse({ filename: "logo.png", dataBase64: "" }).success).toBe(false);
  });

  it("refuses a body larger than the logo limit allows", () => {
    const tooBig = "A".repeat(Math.ceil((MAX_LOGO_BYTES * 4) / 3) + 100);
    expect(logoUploadSchema.safeParse({ filename: "logo.png", dataBase64: tooBig }).success).toBe(false);
  });
});

describe("companyProfileSchema tax number", () => {
  const base = { name: "MOROZ TOBACCO" };

  it("accepts a tax number, and treats a blank one as none", () => {
    expect(companyProfileSchema.parse({ ...base, taxNo: " 10012345 " }).taxNo).toBe("10012345");
    expect(companyProfileSchema.parse({ ...base, taxNo: "" }).taxNo).toBeNull();
    expect(companyProfileSchema.parse(base).taxNo).toBeUndefined();
  });

  it("refuses an absurdly long one", () => {
    expect(companyProfileSchema.safeParse({ ...base, taxNo: "1".repeat(61) }).success).toBe(false);
  });
});
