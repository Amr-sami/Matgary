import type { Metadata } from "next";
import { DeleteAccountContent } from "./DeleteAccountContent";
import { isLocale } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";

/**
 * Public "how to delete your account" page — no login needed. Google Play's
 * account-deletion policy requires a URL like this in the Data safety form
 * (for people who no longer have the app); Apple accepts it as the support
 * reference for 5.1.1(v).
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ lang: string }>;
}): Promise<Metadata> {
  const { lang } = await params;
  if (!isLocale(lang)) return {};
  const dict = await getDictionary(lang);
  return {
    title: dict.marketing.deleteAccount.meta.title,
    description: dict.marketing.deleteAccount.meta.description,
  };
}

export default function DeleteAccountPage() {
  return <DeleteAccountContent />;
}
