"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { KeyRound, Loader2, Phone } from "lucide-react";
import { useRouter } from "next/navigation";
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
import { apiRequest, getErrorMessage } from "@/lib/api-client";

export function ForgotPasswordPage() {
  const t = useTranslations("auth");
  const tCommon = useTranslations("common");
  const tValidation = useTranslations("validation");
  const router = useRouter();
  const [step, setStep] = useState<"request" | "reset">("request");
  const [phone, setPhone] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const requestSchema = useMemo(
    () =>
      z.object({
        phone: z.string().trim().regex(/^\+?\d{8,15}$/, tValidation("phoneInvalid")),
      }),
    [tValidation],
  );

  const resetSchema = useMemo(
    () =>
      z
        .object({
          otp: z.string().trim().regex(/^\d{6}$/, tValidation("otpInvalid")),
          password: z.string().min(8, tValidation("passwordMin")).max(128, tValidation("passwordMax")),
          confirmPassword: z.string().min(1, tValidation("passwordConfirmRequired")),
        })
        .refine((values) => values.password === values.confirmPassword, {
          message: tValidation("passwordMismatch"),
          path: ["confirmPassword"],
        }),
    [tValidation],
  );

  const requestForm = useForm<z.infer<typeof requestSchema>>({
    resolver: zodResolver(requestSchema),
    defaultValues: { phone: "" },
  });

  const resetForm = useForm<z.infer<typeof resetSchema>>({
    resolver: zodResolver(resetSchema),
    defaultValues: { otp: "", password: "", confirmPassword: "" },
  });
  const resetPassword = useWatch({ control: resetForm.control, name: "password" });
  const resetConfirmPassword = useWatch({ control: resetForm.control, name: "confirmPassword" });

  const resetSubmitting = resetForm.formState.isSubmitting || success === t("resetSuccess");

  return (
    <AuthLayout
      title={step === "request" ? t("forgotTitle") : t("resetTitle")}
      description={step === "request" ? t("forgotDescription") : t("resetDescription")}
    >
      {step === "request" ? (
        <form
          className="space-y-5"
          onSubmit={requestForm.handleSubmit(async (values) => {
            setFormError(null);
            try {
              await apiRequest<{ message: string }>("/auth/forgot-password", {
                method: "POST",
                body: JSON.stringify({ phone: values.phone }),
              });
              setPhone(values.phone);
              setSuccess(t("otpSent"));
              setStep("reset");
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
            error={requestForm.formState.errors.phone?.message}
            {...requestForm.register("phone")}
          />
          {formError ? <AuthFormError message={formError} /> : null}
          <AuthSubmitButton loading={requestForm.formState.isSubmitting}>
            {requestForm.formState.isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                {tCommon("loading")}
              </>
            ) : (
              t("sendOtpAction")
            )}
          </AuthSubmitButton>
          <AuthSwitchLink prompt={t("hasAccount")} href="/login" action={t("loginAction")} />
        </form>
      ) : (
        <form
          className="space-y-5"
          onSubmit={resetForm.handleSubmit(async (values) => {
            setFormError(null);
            try {
              await apiRequest<{ message: string }>("/auth/reset-password", {
                method: "POST",
                body: JSON.stringify({ phone, otp: values.otp, password: values.password }),
              });
              setSuccess(t("resetSuccess"));
              router.replace("/login");
            } catch (error) {
              setFormError(getAuthErrorMessage(error, t("networkError"), getErrorMessage));
            }
          })}
        >
          {success ? (
            <p role="status" className="rounded-[14px] border border-[#B7E4C7] bg-[#E8F7EF] px-3 py-2.5 text-sm text-[#004D36]">
              {success}
            </p>
          ) : null}
          <AuthTextField
            id="otp"
            label={t("otp")}
            icon={KeyRound}
            placeholder={t("otpPlaceholder")}
            autoComplete="one-time-code"
            inputMode="numeric"
            ltr
            error={resetForm.formState.errors.otp?.message}
            {...resetForm.register("otp")}
          />
          <PasswordField
            id="password"
            label={t("newPassword")}
            placeholder={t("newPassword")}
            value={resetPassword}
            onChange={(value) => resetForm.setValue("password", value, { shouldValidate: true })}
            error={resetForm.formState.errors.password?.message}
            autoComplete="new-password"
          />
          <PasswordField
            id="confirmPassword"
            label={t("confirmPassword")}
            placeholder={t("confirmPassword")}
            value={resetConfirmPassword}
            onChange={(value) => resetForm.setValue("confirmPassword", value, { shouldValidate: true })}
            error={resetForm.formState.errors.confirmPassword?.message}
            autoComplete="new-password"
          />
          {formError ? <AuthFormError message={formError} /> : null}
          <AuthSubmitButton loading={resetSubmitting}>
            {resetSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                {success === t("resetSuccess") ? t("resetSuccess") : tCommon("loading")}
              </>
            ) : (
              t("resetAction")
            )}
          </AuthSubmitButton>
          <AuthSwitchLink prompt={t("hasAccount")} href="/login" action={t("loginAction")} />
        </form>
      )}
    </AuthLayout>
  );
}
