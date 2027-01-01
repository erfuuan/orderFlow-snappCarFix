"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, Phone, User } from "lucide-react";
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

export function SignupPage() {
  const t = useTranslations("auth");
  const tCommon = useTranslations("common");
  const tValidation = useTranslations("validation");
  const { signup } = useAuth();
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const schema = useMemo(
    () =>
      z.object({
        firstName: z.string().trim().min(2, tValidation("firstNameRequired")).max(255),
        lastName: z.string().trim().min(2, tValidation("lastNameRequired")).max(255),
        phone: z.string().trim().regex(/^\+?\d{8,15}$/, tValidation("phoneInvalid")),
        password: z.string().min(8, tValidation("passwordMin")).max(128, tValidation("passwordMax")),
      }),
    [tValidation],
  );

  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { firstName: "", lastName: "", phone: "", password: "" },
  });
  const password = useWatch({ control: form.control, name: "password" });

  const submitting = form.formState.isSubmitting || success;

  return (
    <AuthLayout title={t("signupTitle")} description={t("signupDescription")}>
      <form
        className="space-y-3.5"
        onSubmit={form.handleSubmit(async (values) => {
          setFormError(null);
          try {
            await signup(values.firstName, values.lastName, values.phone, values.password);
            setSuccess(true);
          } catch (error) {
            setFormError(getAuthErrorMessage(error, t("networkError"), getErrorMessage));
          }
        })}
      >
        <AuthTextField
          id="firstName"
          label={tCommon("firstName")}
          icon={User}
          placeholder={tCommon("firstName")}
          autoComplete="given-name"
          error={form.formState.errors.firstName?.message}
          {...form.register("firstName")}
        />
        <AuthTextField
          id="lastName"
          label={tCommon("lastName")}
          icon={User}
          placeholder={tCommon("lastName")}
          autoComplete="family-name"
          error={form.formState.errors.lastName?.message}
          {...form.register("lastName")}
        />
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
          autoComplete="new-password"
        />
        {formError ? <AuthFormError message={formError} /> : null}
        {success ? (
          <p role="status" className="rounded-[14px] border border-[#B7E4C7] bg-[#E8F7EF] px-3 py-2.5 text-sm text-[#004D36]">
            {t("signupSuccess")}
          </p>
        ) : null}
        <AuthSubmitButton loading={submitting}>
          {submitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              {success ? t("signupSuccess") : tCommon("loading")}
            </>
          ) : (
            t("signupAction")
          )}
        </AuthSubmitButton>
        <AuthSwitchLink prompt={t("hasAccount")} href="/login" action={t("loginAction")} />
      </form>
    </AuthLayout>
  );
}
