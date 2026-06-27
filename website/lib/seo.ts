import type { Metadata } from "next";
import { publicPath, type PublicPage } from "./routes";
import { site } from "./site";
import { locales, type Locale } from "./translations";

type SeoCopy = Record<Locale, Record<PublicPage, { title: string; description: string }>>;

const ogLocale: Record<Locale, string> = {
  en: "en_US",
  ru: "ru_RU",
  es: "es_ES",
  ar: "ar",
};

const seoCopy: SeoCopy = {
  en: {
    home: {
      title: `${site.brand} · Local-first AI source watch`,
      description:
        "grpsignal watches Telegram groups, feeds, and local marketplaces in your own environment with AI-assisted search setup.",
    },
    download: {
      title: "Download grpsignal",
      description:
        "Private beta desktop access and setup notes for the grpsignal local AI source watcher.",
    },
    pricing: {
      title: "grpsignal pricing",
      description:
        "grpsignal is free during the pilot release. Monthly and annual prices are future previews; lifetime funding can support the project.",
    },
    faq: {
      title: "grpsignal FAQ",
      description:
        "Questions about grpsignal local-first AI assistance, Telegram source modes, privacy, and early access.",
    },
  },
  ru: {
    home: {
      title: "grpsignal · локальный ИИ-поиск по источникам",
      description:
        "grpsignal локально следит за Telegram-группами, лентами и локальными маркетплейсами, помогая ИИ точнее настроить поиск.",
    },
    download: {
      title: "Скачать grpsignal",
      description:
        "Приватный бета-доступ к desktop-приложению grpsignal и инструкции по настройке локального ИИ-поиска по источникам.",
    },
    pricing: {
      title: "Цены grpsignal",
      description:
        "grpsignal бесплатен во время пилотного релиза. Месячная и годовая цены - ориентир на будущее; пожизненный доступ может поддержать проект.",
    },
    faq: {
      title: "Вопросы и ответы grpsignal",
      description:
        "Ответы о grpsignal, локальном ИИ-помощнике, Telegram-источниках, приватности и раннем доступе.",
    },
  },
  es: {
    home: {
      title: "grpsignal · vigilancia local de fuentes con IA",
      description:
        "grpsignal vigila grupos de Telegram, feeds y marketplaces locales en tu entorno, con IA para afinar la búsqueda.",
    },
    download: {
      title: "Descargar grpsignal",
      description:
        "Acceso beta privado y notas de configuración para el asistente local de búsqueda de fuentes grpsignal.",
    },
    pricing: {
      title: "Precios de grpsignal",
      description:
        "grpsignal es gratis durante el lanzamiento piloto. Los precios mensual y anual son vistas futuras; el acceso permanente puede apoyar el proyecto.",
    },
    faq: {
      title: "Preguntas frecuentes de grpsignal",
      description:
        "Preguntas sobre grpsignal, asistencia local-first con IA, fuentes de Telegram, privacidad y acceso anticipado.",
    },
  },
  ar: {
    home: {
      title: "grpsignal · مراقبة مصادر محلية بالذكاء الاصطناعي",
      description:
        "يراقب grpsignal مجموعات Telegram والخلاصات والأسواق المحلية داخل بيئتك، مع الذكاء الاصطناعي لتحسين إعداد البحث.",
    },
    download: {
      title: "تنزيل grpsignal",
      description:
        "وصول تجريبي خاص وملاحظات إعداد لمساعد grpsignal المحلي لمراقبة المصادر بالذكاء الاصطناعي.",
    },
    pricing: {
      title: "أسعار grpsignal",
      description:
        "grpsignal مجاني أثناء الإصدار التجريبي. الأسعار الشهرية والسنوية معاينات مستقبلية، والوصول الدائم يمكنه دعم المشروع.",
    },
    faq: {
      title: "أسئلة grpsignal",
      description:
        "أسئلة حول grpsignal ومساعدة الذكاء الاصطناعي المحلية ومصادر Telegram والخصوصية والوصول المبكر.",
    },
  },
};

function languageAlternates(page: PublicPage) {
  return Object.fromEntries([
    ...locales.map((locale) => [locale.code, publicPath(page, locale.code)]),
    ["x-default", publicPath(page, "en")],
  ]);
}

export function marketingMetadata(page: PublicPage, locale: Locale = "en"): Metadata {
  const copy = seoCopy[locale][page];
  const path = publicPath(page, locale);
  const alternateLocale = locales
    .map((item) => item.code)
    .filter((code) => code !== locale)
    .map((code) => ogLocale[code]);

  return {
    title: copy.title,
    description: copy.description,
    alternates: {
      canonical: path,
      languages: languageAlternates(page),
    },
    openGraph: {
      type: "website",
      url: path,
      title: copy.title,
      description: copy.description,
      siteName: site.brand,
      locale: ogLocale[locale],
      alternateLocale,
    },
    twitter: {
      card: "summary_large_image",
      title: copy.title,
      description: copy.description,
    },
  };
}
