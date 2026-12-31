"use client";

import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { usePreviewMode } from "@/hooks/use-preview-mode";

export function DemoScenarios() {
  const preview = usePreviewMode();
  const t = useTranslations("orders");
  const scenarios = t.raw("scenarios") as string[];

  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle>{t("scenariosTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm text-muted-foreground">
        <p>{t("scenariosIntro")}</p>
        {!preview.enabled ? <p>{t("scenariosLive")}</p> : null}
        <ul className="list-disc space-y-1 ps-5">
          {scenarios.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
