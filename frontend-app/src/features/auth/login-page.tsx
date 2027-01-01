"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, Phone } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import {
  AuthFormError,
  AuthLayout,
  AuthSubmitButton,
  AuthSwitchLink,
  AuthTextField,
  getAuthErrorMessage,
} from "@/features/auth/auth-layout";
import { PasswordField } from "@/features/auth/password-field";
import { getErrorMessage } from "@/lib/api-client";
import { useAuth } from "@/providers/auth-provider";

export function LoginPage() {
  const t = useTranslations("auth");
  const tCommon = useTranslations("common");
  const tValidation = useTranslations("validation");
  const { login } = useAuth();
  const [formError, setFormError] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        phone: z.string().trim().regex(/^\+?\d{8,15}$/, tValidation("phoneInvalid")),
        password: z.string().min(8, tValidation("passwordMin")).max(128, tValidation("passwordMax")),
      }),
    [tValidation],
  );

  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { phone: "", password: "" },
  });
  const password = useWatch({ control: form.control, name: "password" });

  return (
    <AuthLayout title={t("loginTitle")} description={t("loginDescription")}>
      <form
        className="space-y-5"
        onSubmit={form.handleSubmit(async (values) => {
          setFormError(null);
          try {
            await login(values.phone, values.password);
          } catch (error) {
            setFormError(getAuthErrorMessage(error, t("networkError"), getErrorMessage));
          }
        })}
      >
        <AuthTextField
          id="phone"
          label={tCommon("phone")}
          icon={Phone}
          placeholder={t("phonePlaceholder")}
          autoComplete="tel"
          inputMode="tel"
          ltr
          error={form.formState.errors.phone?.message}
          {...form.register("phone")}
        />
        <PasswordField
          id="password"
          label={t("password")}
          placeholder={t("password")}
          value={password}
          onChange={(value) => form.setValue("password", value, { shouldValidate: true })}
          error={form.formState.errors.password?.message}
          autoComplete="current-password"
        />
        <div className="flex justify-end">
          <Link href="/forgot-password" className="text-sm font-bold text-[#008C3D] hover:underline">
            {t("forgotPassword")}
          </Link>
        </div>
        {formError ? <AuthFormError message={formError} /> : null}
        <AuthSubmitButton loading={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              {tCommon("loading")}
            </>
          ) : (
            t("loginAction")
          )}
        </AuthSubmitButton>
        <AuthSwitchLink prompt={t("noAccount")} href="/signup" action={t("signupAction")} />
      </form>
    </AuthLayout>
  );
}
