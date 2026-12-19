import { useState } from "react";
import type * as ImagePicker from "expo-image-picker";
import { ApiError, catalog } from "@matgary/api-client";
import { api } from "@/api/client";
import { t } from "@/i18n";
import { pickLibraryPhoto, uploadPart } from "@/lib/productPhoto";

// ---------------------------------------------------------------------------
// Receipt logo picker, shared by settings/store and settings/receipt. POST
// /api/uploads/product-image with kind=receipt-logo: the server validates
// (owner, jpg/png/webp, ≥ 64 px, ≤ 3 MB), trims the margins, resizes to
// ≤ 320 px and stores a small WebP (apps/web/lib/logo-image.ts), then writes
// settings.receiptLogoUrl for the active branch itself, so the only follow-up
// is a query invalidation — the preview re-reads `server`.
//
// No crop: logos are usually wide, and the iOS editor forces a square. The
// server does the shrinking, so the picker only has to stay under 3 MB.
const LOGO_MAX_BYTES = 3 * 1024 * 1024;

const LOGO_PICKER_OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ["images"],
  allowsEditing: false,
  quality: 0.8,
  exif: false,
};

export function useLogoPicker(onDone: () => Promise<unknown>) {
  const [status, setStatus] = useState<"idle" | "uploading" | "done" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const pick = async () => {
    setMessage(null);
    const res = await pickLibraryPhoto({
      options: LOGO_PICKER_OPTIONS,
      maxBytes: LOGO_MAX_BYTES,
      base: "logo",
    });
    if (res.kind === "cancelled") return;
    if (res.kind !== "picked") {
      setStatus("error");
      setMessage(
        res.kind === "tooBig"
          ? t("mobile.settings.logoTooBig")
          : res.kind === "denied"
            ? t("mobile.product.libraryDenied")
            : t("mobile.product.photoPickFailed"),
      );
      return;
    }
    setStatus("uploading");
    try {
      await catalog.uploadReceiptLogo(api, uploadPart(res.photo));
      await onDone();
      setStatus("done");
      setMessage(t("mobile.settings.logoUploaded"));
    } catch (e) {
      setStatus("error");
      setMessage(
        e instanceof ApiError && e.code === "LOGO_TOO_SMALL"
          ? t("mobile.settings.logoTooSmall")
          : e instanceof ApiError && (e.code === "LOGO_NOT_AN_IMAGE" || e.code === "LOGO_BAD_TYPE")
            ? t("mobile.settings.logoNotImage")
          : e instanceof ApiError && (e.status === 400 || e.status === 413)
          ? t("mobile.settings.logoTooBig")
          : e instanceof ApiError && e.status === 403
            ? t("mobile.common.forbidden")
            : t("mobile.settings.logoUploadFailed"),
      );
    }
  };
  return { pick, status, message };
}
