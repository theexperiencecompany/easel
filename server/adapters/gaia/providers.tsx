// @ts-nocheck: these imports resolve inside the codebase being drawn, not here.
import { ThemeProvider } from "@openuidev/react-ui/ThemeProvider";
import { QueryClientProvider } from "@tanstack/react-query";
import { domMax, LazyMotion, MotionGlobalConfig } from "motion/react";
import { NextIntlClientProvider } from "next-intl";
import { defaultFont, getAllFontVariables } from "@/app/fonts";
import { gaiaOpenUITheme } from "@/config/openui/theme";
import { HeroUIProvider } from "@/layouts/HeroUIProvider";
import { getQueryClient } from "@/lib/queryClient";
import { parents } from "./parents.tsx";
import { recordKeys, values } from "./values.ts";

Object.assign(__EASEL__, { parents, values, recordKeys });
// Only the API's address is compiled in. Any other environment variable reads as unset rather than throwing.
globalThis.process ??= { env: {} };

// Pictures show where animations end, not a frame from their middle.
MotionGlobalConfig.skipAnimations = __EASEL__.still;
document.documentElement.classList.add(...getAllFontVariables().split(" "));
document.body.classList.add(defaultFont.className);

/** GAIA's root providers, without its saved query cache and sign-in dialog. */
export default function Providers({ children }) {
  return (
    <NextIntlClientProvider locale="en" messages={{}}>
      <HeroUIProvider>
        <QueryClientProvider client={getQueryClient()}>
          <ThemeProvider mode="dark" darkTheme={gaiaOpenUITheme}>
            <LazyMotion features={domMax}>{children}</LazyMotion>
          </ThemeProvider>
        </QueryClientProvider>
      </HeroUIProvider>
    </NextIntlClientProvider>
  );
}
