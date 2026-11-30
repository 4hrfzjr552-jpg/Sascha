import { enhanceOriginalPhoto } from "./photoEnhance";
import { getSignedImageUrl } from "./supabase";
import type { PantItem } from "../types";
import { getVintedPhotoFileName } from "./vintedShare";

export async function downloadSelectedPhotos(pants: PantItem[]): Promise<number> {
      const parts: BlobPart[] = [], directory: BlobPart[] = [];
      let offset = 0, directorySize = 0;
      const table = Uint32Array.from({ length: 256 }, (_, n) => {
        for (let k = 0; k < 8; k++) n = (n & 1) ? (0xedb88320 ^ (n >>> 1)) : (n >>> 1);
        return n >>> 0;
      });
      let count = 0;
      for (const [pantIndex, pant] of pants.entries()) {
      // Full inventory export: include all original photos, including the article-number bag.
      const photos = pant.images;
      for (let i = 0; i < photos.length; i++) {
        const original = photos[i];
        const source = original.storagePath ? (await getSignedImageUrl(original.storagePath)) || original.dataUrl : original.dataUrl;
        const corrected = await enhanceOriginalPhoto({ ...original, dataUrl: source });
        const response = await fetch(corrected.dataUrl);
        if (!response.ok) throw new Error("Foto " + (i + 1) + " konnte nicht geladen werden.");
        const blob = await response.blob();
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const name = new TextEncoder().encode(`${pantIndex + 1}_${getVintedPhotoFileName(pant, i, blob.type)}`);
        let crc = 0xffffffff;
        for (const byte of bytes) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
        crc = (crc ^ 0xffffffff) >>> 0;
        const local = new DataView(new ArrayBuffer(30));
        local.setUint32(0, 0x04034b50, true);
        local.setUint16(4, 20, true);
        local.setUint16(6, 0x800, true);
        local.setUint16(12, 33, true);
        local.setUint32(14, crc, true);
        local.setUint32(18, bytes.length, true);
        local.setUint32(22, bytes.length, true);
        local.setUint16(26, name.length, true);
        const central = new DataView(new ArrayBuffer(46));
        central.setUint32(0, 0x02014b50, true);
        central.setUint16(4, 20, true);
        central.setUint16(6, 20, true);
        central.setUint16(8, 0x800, true);
        central.setUint16(14, 33, true);
        central.setUint32(16, crc, true);
        central.setUint32(20, bytes.length, true);
        central.setUint32(24, bytes.length, true);
        central.setUint16(28, name.length, true);
        central.setUint32(42, offset, true);
        parts.push(local.buffer, name, bytes);
        directory.push(central.buffer, name);
        offset += 30 + name.length + bytes.length;
        directorySize += 46 + name.length;
        count++;
      }
      }
      if (!count) throw new Error("Keine Fotos vorhanden.");
      const end = new DataView(new ArrayBuffer(22));
      end.setUint32(0, 0x06054b50, true);
      end.setUint16(8, count, true);
      end.setUint16(10, count, true);
      end.setUint32(12, directorySize, true);
      end.setUint32(16, offset, true);
      const url = URL.createObjectURL(new Blob([...parts, ...directory, end.buffer], { type: "application/zip" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "Sascha_AI_" + pants.length + "_Hosen.zip";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      return count;

}
