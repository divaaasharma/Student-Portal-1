import React, { useEffect, useRef, useState } from "react";
import apiClient from "../api/client";

type TurnstileApi = {
  render: (
    element: HTMLElement,
    options: { sitekey: string; callback: (token: string) => void },
  ) => string;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export function isCaptchaRequired(error: unknown): boolean {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return detail === "captcha_required";
}

export const LoginCaptcha: React.FC<{ onToken: (token: string) => void }> = ({ onToken }) => {
  const holder = useRef<HTMLDivElement | null>(null);
  const [siteKey, setSiteKey] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .get<{ site_key: string | null }>("/auth/captcha-config")
      .then((response) => {
        if (!cancelled) setSiteKey(response.data.site_key || null);
      })
      .catch(() => {
        if (!cancelled) setSiteKey(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!siteKey || !holder.current) return undefined;
    let widgetId = "";
    let script: HTMLScriptElement | null = null;
    const render = () => {
      if (!holder.current || !window.turnstile) return;
      widgetId = window.turnstile.render(holder.current, {
        sitekey: siteKey,
        callback: onToken,
      });
    };
    if (window.turnstile) {
      render();
    } else {
      script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = render;
      document.body.appendChild(script);
    }
    return () => {
      if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
      if (script) script.remove();
    };
  }, [onToken, siteKey]);

  if (!siteKey) return null;
  return <div ref={holder} className="my-3" />;
};