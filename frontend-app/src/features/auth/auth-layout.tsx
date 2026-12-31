"use client";

import { ArrowLeft, ArrowRight, BarChart3, ChevronDown, Globe, Layers, Zap, type LucideIcon } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { localeDir } from "@/i18n/config";
import { cn } from "@/lib/utils";
import { useI18n } from "@/providers/i18n-provider";

export const authInputClassName =
  "h-[52px] rounded-full border-[#E4E7EC] bg-white text-[15px] text-[#111827] shadow-none transition-[border-color,box-shadow] placeholder:text-[#6B7280] focus-visible:border-[#008C3D] focus-visible:ring-[#008C3D]/15";

const WORKSHOP_SRC = "/images/auth-workshop.webp";

export function AuthLayout({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  const t = useTranslations("auth");
  const tCommon = useTranslations("common");
  const { locale, setLocale } = useI18n();
  const rtl = localeDir(locale) === "rtl";

  const features: { icon: LucideIcon; label: string }[] = [
    { icon: Zap, label: t("featureAsync") },
    { icon: Layers, label: t("featureInventory") },
    { icon: BarChart3, label: t("featureMonitoring") },
  ];

  return (
    <div dir="ltr" className="relative h-dvh overflow-hidden bg-[#FAFBFD] text-[#111827]">
      <svg aria-hidden="true" className="absolute h-0 w-0">
        <defs>
          <clipPath id="auth-brand-clip" clipPathUnits="objectBoundingBox">
            <path d="M0,0 H0.495 C0.482,0.08 0.470,0.17 0.460,0.27 C0.448,0.38 0.438,0.45 0.437,0.51 C0.438,0.60 0.448,0.70 0.460,0.80 C0.472,0.89 0.485,0.95 0.496,1 H0 Z" />
          </clipPath>
        </defs>
      </svg>

      <aside
        className="absolute inset-0 hidden overflow-hidden bg-[#045C38] text-white md:block"
        style={{ clipPath: "url(#auth-brand-clip)" }}
      >
        <div className="absolute inset-0 bg-[linear-gradient(180deg,#043D28_0%,#045C38_36%,#07804C_68%,#14A86A_100%)]" />
        <div
          className="absolute bottom-0 left-0 h-[84%] w-[56%] bg-cover bg-left-bottom bg-no-repeat"
          style={{ backgroundImage: `url('${WORKSHOP_SRC}')` }}
        />
        <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(3,52,34,0.42)_0%,rgba(4,78,48,0.22)_46%,rgba(10,120,74,0.12)_100%)]" />
        <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(6,92,54,0.18)_0%,rgba(4,84,50,0.38)_22%,rgba(3,70,42,0.82)_42%,rgba(3,62,38,0.96)_54%,#045338_64%)]" />

        <svg aria-hidden="true" className="pointer-events-none absolute -left-10 -top-12 h-[300px] w-[320px]" viewBox="0 0 320 300" fill="none">
          <path d="M0 0h214c-8 58-46 96-108 112C58 124 18 96 0 148V0Z" fill="#3DDC84" fillOpacity="0.58" />
          <path d="M28 8c52-22 118-6 142 42 20 40-2 86-46 102-48 18-104 0-128-42C-16 78-8 24 28 8Z" fill="#7BE0A8" fillOpacity="0.30" />
        </svg>

        <div
          dir={rtl ? "rtl" : "ltr"}
          className="relative z-10 flex h-full w-[42.5%] -translate-y-[clamp(28px,8.1vh,70px)] flex-col justify-center px-8 lg:px-12 xl:px-14"
        >
          <div className="w-full max-w-[460px] text-start">
            <h2 className={rtl ? "text-[28px] font-extrabold leading-[1.32] tracking-tight lg:text-[42px]" : "text-[28px] font-extrabold leading-[1.25] tracking-tight lg:text-[40px]"}>
              <span className="block lg:whitespace-nowrap">{t("brandHeadlineLine1")}</span>
              <span className="block lg:whitespace-nowrap">{t("brandHeadlineLine2")}</span>
            </h2>
            <p className="mt-4 text-[15px] leading-8 text-white">{t("brandDescription")}</p>
            <ul className="mt-9 space-y-5">
              {features.map(({ icon: Icon, label }) => (
                <li key={label} className="flex items-center gap-3.5">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[13px] bg-[#27B56F]/50 text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.10)]">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span className="text-[15px] font-medium leading-7 text-white">{label}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="absolute bottom-7 left-[24.5%] z-10 flex -translate-x-1/2 items-center gap-2">
          <span className="h-2 w-6 rounded-full bg-white" />
          <span className="h-2 w-2 rounded-full bg-white/45" />
          <span className="h-2 w-2 rounded-full bg-white/45" />
        </div>
      </aside>

      <svg aria-hidden="true" className="pointer-events-none absolute -bottom-16 -right-12 z-20 hidden h-[300px] w-[320px] md:block" viewBox="0 0 320 300" fill="none">
        <path d="M320 300H92c22-64 74-104 142-112 36-4 64 14 86 42v70Z" fill="#D3EFDF" />
        <path d="M320 148c-58 6-102 42-112 98 28 12 64 16 112 12V148Z" fill="#E7F7EE" />
      </svg>

      <div dir={rtl ? "rtl" : "ltr"} className="absolute top-5 right-5 z-30">
        <button
          type="button"
          className="inline-flex h-10 items-center gap-2 rounded-full bg-white px-3.5 text-sm font-medium text-[#111827] shadow-[0_8px_20px_rgba(17,24,39,0.08)]"
          onClick={() => setLocale(locale === "fa" ? "en" : "fa")}
          aria-label={tCommon("switchLanguage")}
        >
          <Globe className="h-4 w-4 text-[#6B7280]" aria-hidden="true" />
          <span>{locale === "fa" ? tCommon("languageFa") : tCommon("languageEn")}</span>
          <ChevronDown className="h-4 w-4 text-[#6B7280]" aria-hidden="true" />
        </button>
      </div>

      <main
        dir={rtl ? "rtl" : "ltr"}
        className="relative z-10 flex h-dvh w-full flex-col overflow-y-auto md:ml-auto md:w-1/2 md:overflow-y-auto"
      >
        <div dir="ltr" className="flex flex-1 items-center justify-center px-5 py-16 sm:px-8 md:px-16 md:py-8">
          <div dir={rtl ? "rtl" : "ltr"} className="w-full max-w-[588px] rounded-[24px] bg-white px-8 py-11 shadow-[0_18px_48px_rgba(17,24,39,0.06)] sm:px-11 sm:py-12">
            <div className="mb-8 flex flex-col items-center text-center">
              <Image
                src="/snapp-carfix-wordmark.png"
                alt={tCommon("logoAlt")}
                width={172}
                height={91}
                className="mb-7 h-[91px] w-auto object-contain"
                priority
              />
              <h1 className="text-[28px] font-extrabold tracking-tight text-[#111827] lg:text-[30px]">{title}</h1>
              <p className="mt-2 text-sm leading-6 text-[#5F6775]">{description}</p>
            </div>
            {children}
          </div>
        </div>
      </main>
    </div>
  );
}

export function AuthTextField({
  id,
  label,
  icon: Icon,
  error,
  ltr = false,
  className,
  onChange,
  value,
  defaultValue,
  ...props
}: {
  id: string;
  label: string;
  icon: LucideIcon;
  error?: string;
  ltr?: boolean;
} & InputHTMLAttributes<HTMLInputElement>) {
  const errorId = `${id}-error`;
  const [filled, setFilled] = useState(() => String(value ?? defaultValue ?? "").length > 0);
  const useLtrValue = ltr && (filled || String(value ?? "").length > 0);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="sr-only">
        {label}
      </Label>
      <div className="relative">
        <Icon
          aria-hidden="true"
          className="pointer-events-none absolute start-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-[#6B7280]"
        />
        <Input
          id={id}
          value={value}
          defaultValue={defaultValue}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          className={cn(
            authInputClassName,
            useLtrValue ? "px-12 text-left" : "ps-12 pe-4",
            error && "border-destructive focus-visible:border-destructive focus-visible:ring-destructive/20",
            className,
          )}
          {...props}
          dir={useLtrValue ? "ltr" : undefined}
          onChange={(event) => {
            setFilled(event.target.value.length > 0);
            onChange?.(event);
          }}
        />
      </div>
      {error ? (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function AuthFormError({ message }: { message: string }) {
  return (
    <p role="alert" className="rounded-[14px] border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
      {message}
    </p>
  );
}

export function AuthSubmitButton({
  loading,
  disabled,
  children,
}: {
  loading: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  const { locale } = useI18n();
  const Arrow = localeDir(locale) === "rtl" ? ArrowLeft : ArrowRight;

  return (
    <Button
      type="submit"
      className="relative mt-1 h-[52px] w-full rounded-full bg-[#008C3D] text-[16px] font-bold text-white hover:bg-[#007A35] disabled:bg-[#008C3D]/55"
      disabled={disabled || loading}
    >
      {children}
      {loading ? null : <Arrow className="absolute end-5 h-4 w-4" aria-hidden="true" />}
    </Button>
  );
}

export function AuthSwitchLink({
  prompt,
  href,
  action,
}: {
  prompt: string;
  href: string;
  action: string;
}) {
  return (
    <div className="flex items-center gap-3 pt-2">
      <span className="h-px flex-1 bg-[#E6E8EC]" />
      <p className="shrink-0 text-sm text-[#5F6775]">
        {prompt}{" "}
        <Link href={href} className="font-bold text-[#008C3D] hover:underline">
          {action}
        </Link>
      </p>
      <span className="h-px flex-1 bg-[#E6E8EC]" />
    </div>
  );
}

export function getAuthErrorMessage(error: unknown, networkMessage: string, fallback: (error: unknown) => string) {
  if (error instanceof TypeError) return networkMessage;
  return fallback(error);
}
