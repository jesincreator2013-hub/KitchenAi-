import {withAbortTimeout} from './recipeParser';
import {buildLanguageSystemInstruction, resolveLanguageSpec} from './aiAdapter';
import type {CourseDay, CourseQuiz, CourseSceneAction, CourseStepAction} from '../types/kitchen';

/**
 * Tailors a 2D animated SVG scene for EVERY single step inside any Day 1–30 lesson.
 */
export function inferCourseStepAction(stepText: string, fallbackTitle = ''): CourseStepAction {
  const t = `${stepText} ${fallbackTitle}`.toLowerCase();
  if (/\b(wash|rinse|soak|clean|hygiene|damp towel|pat dry)\b/.test(t)) return 'wash';
  if (/\b(temperature|74°c|165°f|71°c|raw|safe|hot handle|burn|steam away|smoke|check)\b/.test(t)) return 'safety';
  if (/\b(chop|slice|dice|cut|claw|knife|blade|peel|mince|crush|grate)\b/.test(t)) return 'chop';
  if (/\b(bake|baking|oven|toothpick|cake|preheat|cupcake)\b/.test(t)) return 'bake';
  if (/\b(pour|add water|measure|drizzle|ladle|liquid|splash)\b/.test(t)) return 'pour';
  if (/\b(mix|whisk|fold|beat|knead|stir together|batter|combine|coat)\b/.test(t)) return 'mix';
  if (/\b(fry|sear|sauté|saute|toss|temper|tadka|roast|smoke|sizzle|brown|golden)\b/.test(t)) return 'fry';
  if (/\b(boil|bubble|rolling)\b/.test(t)) return 'boil';
  if (/\b(simmer|gentle|low heat|stew|melt)\b/.test(t)) return 'simmer';
  if (/\b(rest|cover|cool|chill|settle|turn off)\b/.test(t)) return 'rest';
  if (/\b(taste|lime|salt|sweet|sour|spicy|balanc|season)\b/.test(t)) return 'taste';
  if (/\b(serve|plate|bowl|garnish|enjoy|present)\b/.test(t)) return 'plate';
  if (/\b(heat|flame|stove)\b/.test(t)) return 'heat';
  return 'mix';
}

export interface TranslatedCoursePayload {
  title: string;
  goal: string;
  safetyNote: string;
  lessons: string[];
  quiz?: CourseQuiz;
}

const PREBUNDLED_COURSE_OVERRIDES: Record<string, Record<number, Partial<TranslatedCoursePayload>>> = {
  ta: {
    1: {
      title: 'பாதுகாப்பான கத்தி பிடிப்பு & பலகை அமைப்பு',
      goal: 'கத்தியை நிலையாக பிடித்து, காய்கறி பலகையை பாதுகாப்பாக அமைத்தல்.',
      safetyNote: 'பலகை நழுவாமல் இருக்க அதன் கீழ் ஈரமான துணியை விரிக்கவும்.',
      lessons: [
        'வெட்டாத கையின் விரல்களை பூனை நகம்போல் மடித்து கத்திக்கு வழிகாட்டவும்.',
        'கத்தி கைப்பிடியின் மேல் பகுதியை மெதுவாகப் பிடித்து கட்டுப்படுத்தவும்.',
        'வெள்ளரிக்காய் அல்லது வாழைப்பழத்தை சம அளவில் மெதுவாக நறுக்கி பழகவும்.',
      ],
    },
    2: {
      title: 'அடுப்பு தீ கட்டுப்பாடு',
      goal: 'குறைந்த, நடுத்தர மற்றும் அதிக தீயை சத்தம் மற்றும் வாசனை மூலம் அறிதல்.',
      safetyNote: 'பாத்திர கைப்பிடியை அடுப்பின் உள்பக்கம் திருப்பி வைக்கவும்.',
      lessons: [
        'அதிக தீ தண்ணீரை விரைவாக கொதிக்க வைக்கும்; நடுத்தர தீ வெங்காயத்தை பொன்னிறமாக்கும்.',
        'குறைந்த தீ சாதம், பருப்பு மற்றும் பால் குழம்பை மெதுவாக வேகவைக்கும்.',
        'எண்ணெயில் புகை வந்தால் உடனே தீயை குறைக்கவும்.',
      ],
    },
    3: {
      title: 'தண்ணீர் கொதிப்பு & சரியான முட்டை',
      goal: 'மென்மையான அல்லது நன்கு வெந்த முட்டையை சரியாக சமைத்தல்.',
      safetyNote: 'குழந்தைகள் மற்றும் பெரியவர்களுக்கு முட்டையை நன்கு (71°C) வேகவைக்கவும்.',
    },
  },
  si: {
    1: {
      title: 'ආරක්ෂිත පිහි අල්ලන ක්‍රමය සහ ලෑල්ල සැකසීම',
      goal: 'පිහිය ස්ථාවරව අල්ලා කපන ලෑල්ල ලිස්සා නොයන ලෙස සකස් කිරීම.',
      safetyNote: 'ලෑල්ල ලිස්සා නොයන ලෙස තෙත රෙදි කැබැල්ලක් යටින් තබන්න.',
      lessons: [
        'කපන්නේ නැති අතේ ඇඟිලි මෘදුව නවා පිහියට මඟ පෙන්වන්න.',
        'පිහි මිටට ඉහළින් තලය මෘදුව අල්ලා පහසුවෙන් පාලනය කරන්න.',
        'පිපිඤ්ඤා හෝ කෙසෙල් සමාන ඝණකමකින් සෙමින් කපා පුරුදු වන්න.',
      ],
    },
    2: {
      title: 'ලිපේ ගින්දර පාලනය කිරීම',
      goal: 'අඩු, මධ්‍යම සහ වැඩි ගින්දර ශබ්දයෙන් සහ සුවඳින් හඳුනා ගැනීම.',
      safetyNote: 'භාජන වල හැන්ඩ්ල්ස් ලිපේ ඇතුළත පැත්තට හරවා තබන්න.',
      lessons: [
        'වැඩි ගින්දරින් වතුර ඉක්මනින් උතුරයි; මධ්‍යම ගින්දරින් ළූණු රන්වන් වේ.',
        'අඩු ගින්දරින් බත්, පරිප්පු සහ කිරි කරි මෘදුව පිසේ.',
        'තෙල් දුම් දැමුවහොත් වහාම ගින්දර අඩු කරන්න.',
      ],
    },
    3: {
      title: 'වතුර උතුරුවීම සහ නිවැරදි බිත්තර පිසීම',
      goal: 'මෘදු හෝ තදින් තම්බාගත් බිත්තර නිවැරදිව සකස් කිරීම.',
      safetyNote: 'කුඩා දරුවන් සහ වැඩිහිටියන් සඳහා බිත්තර හොඳින් (71°C) තම්බන්න.',
    },
  },
};

const STORAGE_PREFIX = 'kitchenai_course_i18n_v1_';

export function getDefaultSceneForDay(day: CourseDay): {
  action: CourseSceneAction;
  heatLevel: 'low' | 'medium' | 'high';
  ingredientEmoji: string;
} {
  if (day.sceneAction) {
    return {
      action: day.sceneAction,
      heatLevel: day.defaultHeatLevel ?? 'medium',
      ingredientEmoji: day.ingredientEmoji ?? '🥕',
    };
  }
  const t = `${day.title} ${day.goal}`.toLowerCase();
  if (/knife|chop|onion|dice|board/.test(t)) return {action: 'knife', heatLevel: 'low', ingredientEmoji: '🧅'};
  if (/cake|oven|sponge|flour|bake|cupcake/.test(t)) return {action: 'oven', heatLevel: 'medium', ingredientEmoji: '🎂'};
  if (/balanc|taste|salt|sour|swap|budget|plating/.test(t)) return {action: 'sauce', heatLevel: 'low', ingredientEmoji: '🍋'};
  if (/fried rice|stir|koththu|temper|tadka|remix/.test(t)) return {action: 'stirfry', heatLevel: 'high', ingredientEmoji: '🥦'};
  if (/heat|stove|oil/.test(t)) return {action: 'heat', heatLevel: 'medium', ingredientEmoji: '🔥'};
  return {action: 'boil', heatLevel: day.day === 4 || day.day === 10 ? 'low' : 'medium', ingredientEmoji: '🍚'};
}

export function getCourseQuizForDay(day: CourseDay): CourseQuiz {
  if (day.quiz) return day.quiz;
  const scene = getDefaultSceneForDay(day).action;
  if (scene === 'knife') {
    return {
      question: 'Which finger shape protects your hand while slicing?',
      options: ['Flat outstretched fingers', 'Gentle curled claw grip', 'Thumb pressed under blade'],
      correctIndex: 1,
      explanation: 'A gentle curled claw grip keeps fingertips tucked safely behind your knuckles.',
    };
  }
  if (scene === 'oven') {
    return {
      question: 'Why should you avoid opening the oven door early while baking a cake?',
      options: ['It cools the cake and makes it sink', 'It makes sugar taste salty', 'It stops frosting from melting'],
      correctIndex: 0,
      explanation: 'Sudden cool air collapses fragile rising air bubbles before structure sets.',
    };
  }
  if (scene === 'sauce') {
    return {
      question: 'If a curry tastes flat, what should you try BEFORE adding extra salt?',
      options: ['Turn heat to maximum', 'Add 3 drops of fresh lime or lemon', 'Pour cold water in'],
      correctIndex: 1,
      explanation: 'Bright acidity lifts existing flavors immediately without pushing sodium too high.',
    };
  }
  return {
    question: 'What is the safe internal temperature for cooked chicken & poultry?',
    options: ['55°C / 131°F', '62°C / 145°F', '74°C / 165°F'],
    correctIndex: 2,
    explanation: 'Poultry should always reach 74°C (165°F) internally before serving.',
  };
}

function readCachedTranslation(langCode: string, dayNum: number): TranslatedCoursePayload | null {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${langCode}_${dayNum}`);
    return raw ? (JSON.parse(raw) as TranslatedCoursePayload) : null;
  } catch {
    return null;
  }
}

function writeCachedTranslation(langCode: string, dayNum: number, payload: TranslatedCoursePayload): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${langCode}_${dayNum}`, JSON.stringify(payload));
  } catch {
    // ignore quota errors
  }
}

export function getInstantCourseTranslation(day: CourseDay, languageCode: string): TranslatedCoursePayload {
  const quiz = getCourseQuizForDay(day);
  const base: TranslatedCoursePayload = {
    title: day.title,
    goal: day.goal,
    safetyNote: day.safetyNote,
    lessons: day.lessons,
    quiz,
  };

  if (languageCode === 'en') return base;

  const prebundled = PREBUNDLED_COURSE_OVERRIDES[languageCode]?.[day.day];
  const cached = readCachedTranslation(languageCode, day.day);
  if (cached) return cached;

  if (prebundled) {
    return {
      title: prebundled.title ?? base.title,
      goal: prebundled.goal ?? base.goal,
      safetyNote: prebundled.safetyNote ?? base.safetyNote,
      lessons: prebundled.lessons ?? base.lessons,
      quiz: prebundled.quiz ?? base.quiz,
    };
  }

  return base;
}

export async function translateCourseDayOnDemand(
  day: CourseDay,
  languageCode: string,
  languageName: string
): Promise<TranslatedCoursePayload> {
  const instant = getInstantCourseTranslation(day, languageCode);
  if (languageCode === 'en') return instant;

  const cached = readCachedTranslation(languageCode, day.day);
  if (cached) return cached;

  // Use prebundled instant text for Tamil & Sinhala when already full
  if (PREBUNDLED_COURSE_OVERRIDES[languageCode]?.[day.day]?.lessons) {
    return instant;
  }

  try {
    const langSpec = resolveLanguageSpec(languageCode, languageName);
    const systemInstruction = buildLanguageSystemInstruction(langSpec);
    const data = await withAbortTimeout(async (signal) => {
      const res = await fetch('/api/ai/translate-course', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          languageCode: langSpec.code,
          languageName: langSpec.englishName,
          language: langSpec,
          systemInstruction,
          lesson: instant,
        }),
        signal,
      });
      if (!res.ok) return null;
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('application/json')) return null;
      return (await res.json()) as {lesson?: TranslatedCoursePayload};
    }, 30000);

    if (data?.lesson?.title && Array.isArray(data.lesson.lessons)) {
      const normalized: TranslatedCoursePayload = {
        title: data.lesson.title,
        goal: data.lesson.goal || instant.goal,
        safetyNote: data.lesson.safetyNote || instant.safetyNote,
        lessons: data.lesson.lessons,
        quiz: data.lesson.quiz ?? instant.quiz,
      };
      writeCachedTranslation(languageCode, day.day, normalized);
      return normalized;
    }
  } catch {
    // Graceful fallback to instant text
  }

  return instant;
}
