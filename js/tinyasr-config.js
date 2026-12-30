/**
 * tinyasr-config.js — pinned runtime and model manifest, shared with the worker.
 * (C) The Hyperaudio Project
 * @version 1.3.65 — last changed in release 1.3.65
 * @license AGPL-3.0-only
 */
(function (root) {
  const revision = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84';
  const base = `https://raw.githubusercontent.com/dkaraush/tinyasr/${revision}/`;
  root.HyperaudioTinyASR = Object.freeze({
    revision, base, cacheName: 'tinyasr-models-v1', beam: 4,
    // Standard SIMD, one thread: no WebGPU or cross-origin isolation required.
    wasm: base + 'web/tinyasr.wasm', vad: base + 'models/silero_vad.onnx.gz',
    // Language/variant codes from the pinned upstream web manifest.
    // Bengali uses its dedicated model rather than the older shared pack.
    models: [
      {"value": "af", "label": "Afrikaans", "file": "nl-sv-no-da-is-af.tzf.gz", "modelLabel": "Dutch, Swedish, Norwegian, Danish, Icelandic, Afrikaans"},
      {"value": "sq", "label": "Albanian", "file": "ro-sq.tzf.gz", "modelLabel": "Romanian, Albanian"},
      {"value": "am", "label": "Amharic", "file": "am.tzf.gz", "modelLabel": "Amharic"},
      {"value": "ar-DZ", "label": "Arabic (Algeria)", "file": "ar.tzf.gz", "modelLabel": "Arabic (standard + 11 dialects)"},
      {"value": "ar-EG", "label": "Arabic (Egypt)", "file": "ar.tzf.gz", "modelLabel": "Arabic (standard + 11 dialects)"},
      {"value": "ar-Gulf", "label": "Arabic (Gulf)", "file": "ar.tzf.gz", "modelLabel": "Arabic (standard + 11 dialects)", "languageTag": "ar"},
      {"value": "ar-IQ", "label": "Arabic (Iraq)", "file": "ar.tzf.gz", "modelLabel": "Arabic (standard + 11 dialects)"},
      {"value": "ar-Levantine", "label": "Arabic (Levantine)", "file": "ar.tzf.gz", "modelLabel": "Arabic (standard + 11 dialects)", "languageTag": "ar"},
      {"value": "ar-LY", "label": "Arabic (Libya)", "file": "ar.tzf.gz", "modelLabel": "Arabic (standard + 11 dialects)"},
      {"value": "ar-MR", "label": "Arabic (Mauritania)", "file": "ar.tzf.gz", "modelLabel": "Arabic (standard + 11 dialects)"},
      {"value": "ar-MA", "label": "Arabic (Morocco)", "file": "ar.tzf.gz", "modelLabel": "Arabic (standard + 11 dialects)"},
      {"value": "ar", "label": "Arabic (Standard)", "file": "ar.tzf.gz", "modelLabel": "Arabic (standard + 11 dialects)"},
      {"value": "ar-SD", "label": "Arabic (Sudan)", "file": "ar.tzf.gz", "modelLabel": "Arabic (standard + 11 dialects)"},
      {"value": "ar-TN", "label": "Arabic (Tunisia)", "file": "ar.tzf.gz", "modelLabel": "Arabic (standard + 11 dialects)"},
      {"value": "ar-YE", "label": "Arabic (Yemen)", "file": "ar.tzf.gz", "modelLabel": "Arabic (standard + 11 dialects)"},
      {"value": "hy", "label": "Armenian", "file": "ka-hy.tzf.gz", "modelLabel": "Georgian, Armenian"},
      {"value": "as", "label": "Assamese", "file": "gu-bn-pa-si-or-as.tzf.gz", "modelLabel": "Gujarati, Bengali, Punjabi, Sinhala, Odia, Assamese"},
      {"value": "az", "label": "Azerbaijani", "file": "tr-az.tzf.gz", "modelLabel": "Turkish, Azerbaijani"},
      {"value": "bn", "label": "Bangla", "file": "bn.tzf.gz", "modelLabel": "Bengali"},
      {"value": "ba", "label": "Bashkir", "file": "tt-ba.tzf.gz", "modelLabel": "Tatar, Bashkir"},
      {"value": "be", "label": "Belarusian", "file": "be.tzf.gz", "modelLabel": "Belarusian"},
      {"value": "bs", "label": "Bosnian", "file": "bg-sr-hr-bs-sl-mk.tzf.gz", "modelLabel": "Bulgarian, Serbian, Croatian, Bosnian, Slovenian, Macedonian"},
      {"value": "bg", "label": "Bulgarian", "file": "bg-sr-hr-bs-sl-mk.tzf.gz", "modelLabel": "Bulgarian, Serbian, Croatian, Bosnian, Slovenian, Macedonian"},
      {"value": "my", "label": "Burmese", "file": "my.tzf.gz", "modelLabel": "Burmese"},
      {"value": "yue", "label": "Cantonese", "file": "yue.tzf.gz", "modelLabel": "Cantonese"},
      {"value": "hr", "label": "Croatian", "file": "bg-sr-hr-bs-sl-mk.tzf.gz", "modelLabel": "Bulgarian, Serbian, Croatian, Bosnian, Slovenian, Macedonian"},
      {"value": "cs", "label": "Czech", "file": "pl-cs-sk.tzf.gz", "modelLabel": "Polish, Czech, Slovak"},
      {"value": "da", "label": "Danish", "file": "nl-sv-no-da-is-af.tzf.gz", "modelLabel": "Dutch, Swedish, Norwegian, Danish, Icelandic, Afrikaans"},
      {"value": "nl", "label": "Dutch", "file": "nl-sv-no-da-is-af.tzf.gz", "modelLabel": "Dutch, Swedish, Norwegian, Danish, Icelandic, Afrikaans"},
      {"value": "en", "label": "English", "file": "en-ru-uk.tzf.gz", "modelLabel": "English, Russian, Ukrainian"},
      {"value": "et", "label": "Estonian", "file": "hu-fi-et.tzf.gz", "modelLabel": "Hungarian, Finnish, Estonian"},
      {"value": "fi", "label": "Finnish", "file": "hu-fi-et.tzf.gz", "modelLabel": "Hungarian, Finnish, Estonian"},
      {"value": "fr", "label": "French", "file": "fr-de.tzf.gz", "modelLabel": "French, German"},
      {"value": "ka", "label": "Georgian", "file": "ka-hy.tzf.gz", "modelLabel": "Georgian, Armenian"},
      {"value": "de", "label": "German", "file": "fr-de.tzf.gz", "modelLabel": "French, German"},
      {"value": "el", "label": "Greek", "file": "el.tzf.gz", "modelLabel": "Greek"},
      {"value": "gu", "label": "Gujarati", "file": "gu-bn-pa-si-or-as.tzf.gz", "modelLabel": "Gujarati, Bengali, Punjabi, Sinhala, Odia, Assamese"},
      {"value": "he", "label": "Hebrew", "file": "he.tzf.gz", "modelLabel": "Hebrew"},
      {"value": "hi", "label": "Hindi", "file": "hi-mr-ur.tzf.gz", "modelLabel": "Hindi, Marathi, Urdu"},
      {"value": "hi-Deva", "label": "Hindi (Devanagari)", "file": "hi-mr-ur.tzf.gz", "modelLabel": "Hindi, Marathi, Urdu"},
      {"value": "hu", "label": "Hungarian", "file": "hu-fi-et.tzf.gz", "modelLabel": "Hungarian, Finnish, Estonian"},
      {"value": "is", "label": "Icelandic", "file": "nl-sv-no-da-is-af.tzf.gz", "modelLabel": "Dutch, Swedish, Norwegian, Danish, Icelandic, Afrikaans"},
      {"value": "id", "label": "Indonesian", "file": "id-ms.tzf.gz", "modelLabel": "Indonesian, Malay"},
      {"value": "it", "label": "Italian", "file": "en-es-it-pt.tzf.gz", "modelLabel": "Spanish, Italian, Portuguese"},
      {"value": "ja", "label": "Japanese", "file": "ja.tzf.gz", "modelLabel": "Japanese (Standard, Hiragana, Katakana)"},
      {"value": "ja-Hira", "label": "Japanese (Hiragana)", "file": "ja.tzf.gz", "modelLabel": "Japanese (Standard, Hiragana, Katakana)"},
      {"value": "ja-Kana", "label": "Japanese (Katakana)", "file": "ja.tzf.gz", "modelLabel": "Japanese (Standard, Hiragana, Katakana)"},
      {"value": "kn", "label": "Kannada", "file": "ta-te-kn-ml.tzf.gz", "modelLabel": "Tamil, Telugu, Kannada, Malayalam"},
      {"value": "kk", "label": "Kazakh", "file": "kk-ky.tzf.gz", "modelLabel": "Kazakh, Kyrgyz"},
      {"value": "km", "label": "Khmer", "file": "en-km.tzf.gz", "modelLabel": "Khmer"},
      {"value": "ko", "label": "Korean", "file": "ko.tzf.gz", "modelLabel": "Korean"},
      {"value": "ku-Kurmanji", "label": "Kurdish (Kurmanji)", "file": "ku.tzf.gz", "modelLabel": "Kurdish (Kurmanji, Sorani)", "languageTag": "ku-Latn"},
      {"value": "ku-Sorani", "label": "Kurdish (Sorani)", "file": "ku.tzf.gz", "modelLabel": "Kurdish (Kurmanji, Sorani)", "languageTag": "ckb"},
      {"value": "ky", "label": "Kyrgyz", "file": "kk-ky.tzf.gz", "modelLabel": "Kazakh, Kyrgyz"},
      {"value": "lo", "label": "Lao", "file": "th-lo.tzf.gz", "modelLabel": "Thai, Lao"},
      {"value": "lv", "label": "Latvian", "file": "lt-lv.tzf.gz", "modelLabel": "Lithuanian, Latvian"},
      {"value": "lt", "label": "Lithuanian", "file": "lt-lv.tzf.gz", "modelLabel": "Lithuanian, Latvian"},
      {"value": "mk", "label": "Macedonian", "file": "bg-sr-hr-bs-sl-mk.tzf.gz", "modelLabel": "Bulgarian, Serbian, Croatian, Bosnian, Slovenian, Macedonian"},
      {"value": "ms", "label": "Malay", "file": "id-ms.tzf.gz", "modelLabel": "Indonesian, Malay"},
      {"value": "ml", "label": "Malayalam", "file": "ta-te-kn-ml.tzf.gz", "modelLabel": "Tamil, Telugu, Kannada, Malayalam"},
      {"value": "mr", "label": "Marathi", "file": "hi-mr-ur.tzf.gz", "modelLabel": "Hindi, Marathi, Urdu"},
      {"value": "mr-Deva", "label": "Marathi (Devanagari)", "file": "hi-mr-ur.tzf.gz", "modelLabel": "Hindi, Marathi, Urdu"},
      {"value": "mn", "label": "Mongolian", "file": "mn.tzf.gz", "modelLabel": "Mongolian"},
      {"value": "no-Bokmål", "label": "Norwegian (Bokmål)", "file": "nl-sv-no-da-is-af.tzf.gz", "modelLabel": "Dutch, Swedish, Norwegian, Danish, Icelandic, Afrikaans", "languageTag": "nb"},
      {"value": "no-Nynorsk", "label": "Norwegian (Nynorsk)", "file": "nl-sv-no-da-is-af.tzf.gz", "modelLabel": "Dutch, Swedish, Norwegian, Danish, Icelandic, Afrikaans", "languageTag": "nn"},
      {"value": "or", "label": "Odia", "file": "gu-bn-pa-si-or-as.tzf.gz", "modelLabel": "Gujarati, Bengali, Punjabi, Sinhala, Odia, Assamese"},
      {"value": "fa", "label": "Persian", "file": "fa.tzf.gz", "modelLabel": "Persian"},
      {"value": "pl", "label": "Polish", "file": "pl-cs-sk.tzf.gz", "modelLabel": "Polish, Czech, Slovak"},
      {"value": "pt", "label": "Portuguese", "file": "en-es-it-pt.tzf.gz", "modelLabel": "Spanish, Italian, Portuguese"},
      {"value": "pa", "label": "Punjabi", "file": "gu-bn-pa-si-or-as.tzf.gz", "modelLabel": "Gujarati, Bengali, Punjabi, Sinhala, Odia, Assamese"},
      {"value": "ro", "label": "Romanian", "file": "ro-sq.tzf.gz", "modelLabel": "Romanian, Albanian"},
      {"value": "ru", "label": "Russian", "file": "en-ru-uk.tzf.gz", "modelLabel": "English, Russian, Ukrainian"},
      {"value": "sr", "label": "Serbian (Cyrillic)", "file": "bg-sr-hr-bs-sl-mk.tzf.gz", "modelLabel": "Bulgarian, Serbian, Croatian, Bosnian, Slovenian, Macedonian"},
      {"value": "sr_latn", "label": "Serbian (Latin)", "file": "bg-sr-hr-bs-sl-mk.tzf.gz", "modelLabel": "Bulgarian, Serbian, Croatian, Bosnian, Slovenian, Macedonian", "languageTag": "sr-Latn"},
      {"value": "zh-Hans", "label": "Simplified Chinese", "file": "zh.tzf.gz", "modelLabel": "Chinese (Simplified, Traditional)"},
      {"value": "si", "label": "Sinhala", "file": "gu-bn-pa-si-or-as.tzf.gz", "modelLabel": "Gujarati, Bengali, Punjabi, Sinhala, Odia, Assamese"},
      {"value": "sk", "label": "Slovak", "file": "pl-cs-sk.tzf.gz", "modelLabel": "Polish, Czech, Slovak"},
      {"value": "sl", "label": "Slovenian", "file": "bg-sr-hr-bs-sl-mk.tzf.gz", "modelLabel": "Bulgarian, Serbian, Croatian, Bosnian, Slovenian, Macedonian"},
      {"value": "es", "label": "Spanish", "file": "en-es-it-pt.tzf.gz", "modelLabel": "Spanish, Italian, Portuguese"},
      {"value": "sv", "label": "Swedish", "file": "nl-sv-no-da-is-af.tzf.gz", "modelLabel": "Dutch, Swedish, Norwegian, Danish, Icelandic, Afrikaans"},
      {"value": "tg", "label": "Tajik", "file": "tg.tzf.gz", "modelLabel": "Tajik"},
      {"value": "ta", "label": "Tamil", "file": "ta-te-kn-ml.tzf.gz", "modelLabel": "Tamil, Telugu, Kannada, Malayalam"},
      {"value": "tt", "label": "Tatar", "file": "tt-ba.tzf.gz", "modelLabel": "Tatar, Bashkir"},
      {"value": "te", "label": "Telugu", "file": "ta-te-kn-ml.tzf.gz", "modelLabel": "Tamil, Telugu, Kannada, Malayalam"},
      {"value": "th", "label": "Thai", "file": "th-lo.tzf.gz", "modelLabel": "Thai, Lao"},
      {"value": "zh-Hant", "label": "Traditional Chinese", "file": "zh.tzf.gz", "modelLabel": "Chinese (Simplified, Traditional)"},
      {"value": "tr", "label": "Turkish", "file": "tr-az.tzf.gz", "modelLabel": "Turkish, Azerbaijani"},
      {"value": "tk", "label": "Turkmen", "file": "tk.tzf.gz", "modelLabel": "Turkmen"},
      {"value": "uk", "label": "Ukrainian", "file": "en-ru-uk.tzf.gz", "modelLabel": "English, Russian, Ukrainian"},
      {"value": "ur", "label": "Urdu", "file": "hi-mr-ur.tzf.gz", "modelLabel": "Hindi, Marathi, Urdu"},
      {"value": "uz-Cyrl", "label": "Uzbek (Cyrillic)", "file": "uz.tzf.gz", "modelLabel": "Uzbek"},
      {"value": "uz-Latin-Russian", "label": "Uzbek (Latin, Russian)", "file": "uz.tzf.gz", "modelLabel": "Uzbek", "languageTag": "uz-Latn"},
      {"value": "uz-Latn", "label": "Uzbek (Latin)", "file": "uz.tzf.gz", "modelLabel": "Uzbek"},
      {"value": "vi", "label": "Vietnamese", "file": "vi.tzf.gz", "modelLabel": "Vietnamese"},
    ],
  });
  // Stored user choices are restored later by transcribe-prefs. This is only
  // the initial choice: honor browser order, scripts, then fall back to English.
  root.HyperaudioTinyASRPreferredLanguage = function (languages) {
    const parse = (tag) => { try { return new Intl.Locale(tag); } catch (_) { return null; } };
    for (const tag of languages || []) {
      if (typeof tag !== 'string') continue;
      const exact = root.HyperaudioTinyASR.models.find((m) => m.value.toLowerCase() === tag.toLowerCase());
      if (exact) return exact.value;
      const locale = parse(tag);
      if (!locale) continue;
      const language = locale.language === 'no' ? 'nb' : locale.language;
      const candidates = root.HyperaudioTinyASR.models.filter((m) => parse(m.languageTag || m.value)?.language === language);
      if (!candidates.length) continue;
      const script = locale.script || locale.maximize().script;
      const compatible = candidates.filter((m) => parse(m.languageTag || m.value).maximize().script === script);
      const pool = compatible.length ? compatible : candidates;
      const match = pool.find((m) => (m.languageTag || m.value).toLowerCase() === locale.baseName.toLowerCase())
        || pool.find((m) => m.value === language) || pool[0];
      return match.value;
    }
    return 'en';
  };
})(typeof self !== 'undefined' ? self : globalThis);
