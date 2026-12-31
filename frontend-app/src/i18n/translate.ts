import en from "../../messages/en.json";
import fa from "../../messages/fa.json";
import { getLocale } from "@/i18n/locale";

type MessageValue = string | string[] | { [key: string]: MessageValue };

function lookup(messages: MessageValue, path: string): string | undefined {
  const value = path.split(".").reduce<MessageValue | undefined>((current, key) => {
    if (!current || typeof current === "string" || Array.isArray(current)) return undefined;
    return current[key];
  }, messages);
  return typeof value === "string" ? value : undefined;
}

export function tStatic(path: string, values?: Record<string, string | number>): string {
  const messages = (getLocale() === "en" ? en : fa) as MessageValue;
  const template = lookup(messages, path) ?? path;
  if (!values) return template;
  return Object.entries(values).reduce(
    (result, [key, value]) => result.replaceAll(`{${key}}`, String(value)),
    template,
  );
}
