import crypto from 'crypto';
import path from 'path';
import {fileURLToPath} from 'url';
import {createRequire} from 'module';
import {BAKING_RECIPES} from '../src/data/bakingRecipes.ts';
import {CONTINENT_RECIPES} from '../src/data/continentRecipes.ts';
import {STARTER_RECIPES} from '../src/data/starterRecipes.ts';
import {VERIFIED_SWEETS} from '../src/data/verifiedSweets.ts';
import type {Recipe} from '../src/types/kitchen.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DB_PATH = path.resolve(__dirname, '..', 'recipes.db');

export interface DbRecipeRow {
  id: string;
  title: string;
  continent: string;
  cuisine: string;
  cook_minutes: number;
  servings: number;
  ingredients_json: string;
  steps_json: string;
  source: string;
  source_url: string;
  created_at: string;
}

export interface StoredRecipeInput {
  id: string;
  title: string;
  continent?: string;
  cuisine?: string;
  category?: string;
  cookMinutes?: number;
  servings?: number;
  ingredients: unknown[];
  steps: unknown[];
  equipment?: unknown[];
  chefTips?: unknown[];
  imageUrl?: string;
  source?: string;
  sourceUrl?: string;
}

export interface SavedRecipeRow {
  id: number;
  recipe_id: string;
  title: string;
  confirmed_tasty: number;
  notes: string;
  saved_at: string;
}

export interface CourseProgressRow {
  day: number;
  completed: number;
  updated_at: string;
}

// Type-safe minimal wrapper over Node 22 built-in node:sqlite DatabaseSync
interface SqliteStatement {
  run(...params: unknown[]): {changes: number; lastInsertRowid: number | bigint};
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

let dbInstance: SqliteDatabase | null = null;
let dbInitError: string | null = null;

function openSqliteDatabase(): SqliteDatabase | null {
  if (dbInstance) return dbInstance;
  if (dbInitError) return null;

  try {
    // Use createRequire so bundlers/tsc without node:sqlite types load it cleanly at runtime on Node 22+
    const req = createRequire(import.meta.url);
    const sqliteMod = req('node:sqlite') as {DatabaseSync: new (filename: string) => SqliteDatabase};
    const db = new sqliteMod.DatabaseSync(DB_PATH);

    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS recipes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        continent TEXT NOT NULL DEFAULT 'Asia',
        cuisine TEXT NOT NULL DEFAULT 'Fusion',
        cook_minutes INTEGER NOT NULL DEFAULT 25,
        servings INTEGER NOT NULL DEFAULT 2,
        ingredients_json TEXT NOT NULL DEFAULT '[]',
        steps_json TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL DEFAULT 'starter',
        source_url TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS recipes_fts USING fts5(
        recipe_id UNINDEXED,
        title,
        cuisine,
        continent,
        ingredients_text,
        steps_text
      );

      CREATE TABLE IF NOT EXISTS saved_recipes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        recipe_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        confirmed_tasty INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        saved_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS course_progress (
        day INTEGER PRIMARY KEY,
        completed INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS web_cache (
        query_hash TEXT PRIMARY KEY,
        results_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_cache (
        prompt_hash TEXT PRIMARY KEY,
        response_text TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS recipe_images (
        query_key TEXT PRIMARY KEY,
        image_url TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '',
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS recipe_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        recipe_id TEXT NOT NULL,
        title TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
    `);

    // Safe additive migrations for existing recipes.db files
    for (const ddl of [
      "ALTER TABLE recipes ADD COLUMN category TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE recipes ADD COLUMN image_url TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE recipes ADD COLUMN equipment_json TEXT NOT NULL DEFAULT '[]'",
      "ALTER TABLE recipes ADD COLUMN chef_tips_json TEXT NOT NULL DEFAULT '[]'",
    ]) {
      try {
        db.exec(ddl);
      } catch {
        // column already exists
      }
    }

    dbInstance = db;
    seedInitialRecipes(db);
    return db;
  } catch (err) {
    dbInitError = err instanceof Error ? err.message : String(err);
    console.warn('[kitchenai-db] SQLite unavailable, using client IndexedDB fallback:', dbInitError);
    return null;
  }
}

function buildFtsText(items: unknown[]): string {
  return items
    .map((it) => {
      if (typeof it === 'string') return it;
      if (it && typeof it === 'object') {
        const rec = it as Record<string, unknown>;
        return [rec.name, rec.instruction, rec.tip, rec.unit]
          .filter((v) => typeof v === 'string' && v.trim())
          .join(' ');
      }
      return '';
    })
    .filter(Boolean)
    .join(' ')
    .slice(0, 4000);
}

function upsertRecipeIntoDb(db: SqliteDatabase, input: StoredRecipeInput, onlyIfMissing = false): void {
  const existing = db.prepare('SELECT id FROM recipes WHERE id = ?').get(input.id);
  if (onlyIfMissing && existing) return;

  const title = String(input.title || '').trim().slice(0, 180);
  if (!title) return;

  const continent = String(input.continent || 'Global').slice(0, 40);
  const cuisine = String(input.cuisine || 'Fusion').slice(0, 60);
  const category = String(input.category || '').slice(0, 40);
  const cookMinutes = Math.max(1, Math.round(Number(input.cookMinutes) || 25));
  const servings = Math.max(1, Math.round(Number(input.servings) || 2));
  const ingredientsJson = JSON.stringify(Array.isArray(input.ingredients) ? input.ingredients : []);
  const stepsJson = JSON.stringify(Array.isArray(input.steps) ? input.steps : []);
  const equipmentJson = JSON.stringify(Array.isArray(input.equipment) ? input.equipment : []);
  const chefTipsJson = JSON.stringify(Array.isArray(input.chefTips) ? input.chefTips : []);
  const imageUrl = String(input.imageUrl || '').slice(0, 800);
  const source = String(input.source || 'starter').slice(0, 40);
  const sourceUrl = String(input.sourceUrl || '').slice(0, 500);
  const createdAt = new Date().toISOString();

  db.prepare(`
    INSERT INTO recipes (id, title, continent, cuisine, category, cook_minutes, servings, ingredients_json, steps_json, equipment_json, chef_tips_json, image_url, source, source_url, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      continent = excluded.continent,
      cuisine = excluded.cuisine,
      category = excluded.category,
      cook_minutes = excluded.cook_minutes,
      servings = excluded.servings,
      ingredients_json = excluded.ingredients_json,
      steps_json = excluded.steps_json,
      equipment_json = excluded.equipment_json,
      chef_tips_json = excluded.chef_tips_json,
      image_url = CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE recipes.image_url END,
      source = excluded.source,
      source_url = excluded.source_url
  `).run(
    input.id,
    title,
    continent,
    cuisine,
    category,
    cookMinutes,
    servings,
    ingredientsJson,
    stepsJson,
    equipmentJson,
    chefTipsJson,
    imageUrl,
    source,
    sourceUrl,
    createdAt
  );

  db.prepare('DELETE FROM recipes_fts WHERE recipe_id = ?').run(input.id);
  db.prepare(`
    INSERT INTO recipes_fts (recipe_id, title, cuisine, continent, ingredients_text, steps_text)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    input.id,
    title,
    `${cuisine} ${category}`.trim(),
    continent,
    buildFtsText(input.ingredients),
    buildFtsText(input.steps)
  );
}

function inferContinentFromRecipe(recipe: Recipe): string {
  if (recipe.continent) return recipe.continent;
  if (recipe.cuisine === 'Italian') return 'Europe';
  if (recipe.cuisine === 'Sri Lankan' || recipe.cuisine === 'Indian' || recipe.cuisine === 'South Asian') return 'Asia';
  return 'Global';
}

function seedInitialRecipes(db: SqliteDatabase): void {
  const safeStarter = Array.isArray(STARTER_RECIPES) ? STARTER_RECIPES : [];
  const safeBaking = Array.isArray(BAKING_RECIPES) ? BAKING_RECIPES : [];
  const safeContinent = Array.isArray(CONTINENT_RECIPES) ? CONTINENT_RECIPES : [];
  const safeSweets = Array.isArray(VERIFIED_SWEETS) ? VERIFIED_SWEETS : [];
  const allSeeded: Recipe[] = [
    ...safeStarter,
    ...safeBaking,
    ...safeContinent,
    ...safeSweets,
  ];

  for (const r of allSeeded) {
    if (!r || typeof r !== 'object' || !r.id || !r.title) continue;
    try {
      upsertRecipeIntoDb(
        db,
        {
          id: String(r.id),
          title: String(r.title),
          continent: inferContinentFromRecipe(r),
          cuisine: r.cuisine || 'Global',
          category: r.category || '',
          cookMinutes: (Number(r.prepMinutes) || 0) + (Number(r.cookMinutes) || 0) || 25,
          servings: Number(r.baseServings) || 2,
          ingredients: Array.isArray(r.ingredients) ? r.ingredients : [],
          steps: Array.isArray(r.steps) ? r.steps : [],
          equipment: Array.isArray(r.equipment) ? r.equipment : [],
          chefTips: Array.isArray(r.chefTips) ? r.chefTips : [],
          imageUrl: typeof r.imageUrl === 'string' ? r.imageUrl : '',
          source: 'starter',
          sourceUrl: typeof r.sourceUrl === 'string' ? r.sourceUrl : '',
        },
        true
      );
    } catch (err) {
      console.warn('[kitchenai-db] Skipping malformed seed recipe:', r.id, err instanceof Error ? err.message : err);
    }
  }
}

export function initDatabase(): {ready: boolean; engine: 'sqlite' | 'unavailable'; recipeCount: number; error?: string} {
  const db = openSqliteDatabase();
  if (!db) {
    return {ready: false, engine: 'unavailable', recipeCount: 0, error: dbInitError ?? 'SQLite unavailable'};
  }
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM recipes').get();
  return {
    ready: true,
    engine: 'sqlite',
    recipeCount: Number(countRow?.cnt ?? 0),
  };
}

export function getDatabaseStats(): {ready: boolean; engine: 'sqlite' | 'unavailable'; recipeCount: number; savedCount: number; courseDoneCount: number} {
  const db = openSqliteDatabase();
  if (!db) {
    return {ready: false, engine: 'unavailable', recipeCount: 0, savedCount: 0, courseDoneCount: 0};
  }
  const rCnt = Number(db.prepare('SELECT COUNT(*) as cnt FROM recipes').get()?.cnt ?? 0);
  const sCnt = Number(db.prepare('SELECT COUNT(*) as cnt FROM saved_recipes').get()?.cnt ?? 0);
  const cCnt = Number(db.prepare('SELECT COUNT(*) as cnt FROM course_progress WHERE completed = 1').get()?.cnt ?? 0);
  return {ready: true, engine: 'sqlite', recipeCount: rCnt, savedCount: sCnt, courseDoneCount: cCnt};
}

function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .toLowerCase()
    .replace(/[^a-z0-9\u0B80-\u0BFF\u0D80-\u0DFF\s]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 6);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' OR ');
}

function rowToSummary(row: Record<string, unknown>) {
  let ingredients: unknown[] = [];
  let steps: unknown[] = [];
  let equipment: unknown[] = [];
  let chefTips: unknown[] = [];
  try {
    ingredients = JSON.parse(String(row.ingredients_json || '[]'));
  } catch {
    ingredients = [];
  }
  try {
    steps = JSON.parse(String(row.steps_json || '[]'));
  } catch {
    steps = [];
  }
  try {
    equipment = JSON.parse(String(row.equipment_json || '[]'));
  } catch {
    equipment = [];
  }
  try {
    chefTips = JSON.parse(String(row.chef_tips_json || '[]'));
  } catch {
    chefTips = [];
  }
  return {
    id: String(row.id || ''),
    title: String(row.title || ''),
    continent: String(row.continent || 'Global'),
    cuisine: String(row.cuisine || 'Fusion'),
    category: String(row.category || ''),
    cookMinutes: Number(row.cook_minutes || 25),
    servings: Number(row.servings || 2),
    ingredients: Array.isArray(ingredients) ? ingredients : [],
    steps: Array.isArray(steps) ? steps : [],
    equipment: Array.isArray(equipment) ? equipment : [],
    chefTips: Array.isArray(chefTips) ? chefTips : [],
    imageUrl: String(row.image_url || ''),
    source: String(row.source || 'starter'),
    sourceType:
      row.source === 'themealdb' || row.source === 'web'
        ? 'web'
        : row.source === 'ai-adapted'
          ? 'ai'
          : 'db',
    sourceUrl: String(row.source_url || ''),
    confidenceBadge:
      row.source === 'themealdb' || row.source === 'web'
        ? 'Web Grounded'
        : row.source === 'ai-adapted'
          ? 'AI Adapted'
          : 'Verified Local DB',
    createdAt: String(row.created_at || ''),
  };
}

export function searchRecipesInDb(params: {
  q?: string;
  continent?: string;
  maxMinutes?: number;
  limit?: number;
}) {
  const db = openSqliteDatabase();
  if (!db) return [];

  const q = String(params.q || '').trim();
  const continent = String(params.continent || '').trim();
  const maxMinutes = params.maxMinutes && Number.isFinite(params.maxMinutes) ? Number(params.maxMinutes) : 0;
  const limit = Math.max(1, Math.min(50, Number(params.limit) || 12));

  const ftsQuery = q ? sanitizeFtsQuery(q) : '';

  if (ftsQuery) {
    try {
      const clauses = ['recipes_fts MATCH ?'];
      const bindings: unknown[] = [ftsQuery];
      if (continent && continent !== 'All') {
        clauses.push('r.continent = ?');
        bindings.push(continent);
      }
      if (maxMinutes > 0) {
        clauses.push('r.cook_minutes <= ?');
        bindings.push(maxMinutes);
      }
      bindings.push(limit);

      const sql = `
        SELECT r.*
        FROM recipes_fts f
        JOIN recipes r ON r.id = f.recipe_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY bm25(recipes_fts)
        LIMIT ?
      `;
      const rows = db.prepare(sql).all(...bindings);
      if (rows.length > 0) {
        return rows.map(rowToSummary);
      }
    } catch {
      // fall through to parameterized LIKE query
    }
  }

  // Parameterized LIKE fallback (handles short words / non-Latin scripts cleanly)
  const clauses: string[] = [];
  const bindings: unknown[] = [];
  if (q) {
    const pattern = `%${q}%`;
    clauses.push('(title LIKE ? OR cuisine LIKE ? OR ingredients_json LIKE ?)');
    bindings.push(pattern, pattern, pattern);
  }
  if (continent && continent !== 'All') {
    clauses.push('continent = ?');
    bindings.push(continent);
  }
  if (maxMinutes > 0) {
    clauses.push('cook_minutes <= ?');
    bindings.push(maxMinutes);
  }
  bindings.push(limit);

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.prepare(`SELECT * FROM recipes ${where} ORDER BY created_at DESC LIMIT ?`).all(...bindings);
  return rows.map(rowToSummary);
}

export function getRecipeByIdFromDb(id: string) {
  const db = openSqliteDatabase();
  if (!db) return null;
  const row = db.prepare('SELECT * FROM recipes WHERE id = ?').get(id);
  return row ? rowToSummary(row) : null;
}

export function saveRecipeToDb(input: StoredRecipeInput): {ok: boolean; id: string} {
  const db = openSqliteDatabase();
  if (!db) return {ok: false, id: input.id};
  upsertRecipeIntoDb(db, input, false);
  return {ok: true, id: input.id};
}

export function getSavedRecipesFromDb(): SavedRecipeRow[] {
  const db = openSqliteDatabase();
  if (!db) return [];
  return db
    .prepare('SELECT id, recipe_id, title, confirmed_tasty, notes, saved_at FROM saved_recipes ORDER BY saved_at DESC')
    .all() as unknown as SavedRecipeRow[];
}

export function upsertSavedRecipeInDb(input: {
  recipeId: string;
  title: string;
  confirmedTasty?: boolean;
  notes?: string;
  remove?: boolean;
}): {ok: boolean} {
  const db = openSqliteDatabase();
  if (!db) return {ok: false};
  if (input.remove) {
    db.prepare('DELETE FROM saved_recipes WHERE recipe_id = ?').run(input.recipeId);
    return {ok: true};
  }
  db.prepare(`
    INSERT INTO saved_recipes (recipe_id, title, confirmed_tasty, notes, saved_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(recipe_id) DO UPDATE SET
      title = excluded.title,
      confirmed_tasty = excluded.confirmed_tasty,
      notes = excluded.notes,
      saved_at = excluded.saved_at
  `).run(
    input.recipeId,
    input.title.slice(0, 180),
    input.confirmedTasty ? 1 : 0,
    String(input.notes || '').slice(0, 500),
    new Date().toISOString()
  );
  return {ok: true};
}

export function getCourseProgressFromDb(): CourseProgressRow[] {
  const db = openSqliteDatabase();
  if (!db) return [];
  return db
    .prepare('SELECT day, completed, updated_at FROM course_progress ORDER BY day ASC')
    .all() as unknown as CourseProgressRow[];
}

export function setCourseProgressInDb(day: number, completed: boolean): {ok: boolean} {
  const db = openSqliteDatabase();
  if (!db) return {ok: false};
  const safeDay = Math.max(1, Math.min(30, Math.round(day)));
  db.prepare(`
    INSERT INTO course_progress (day, completed, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET
      completed = excluded.completed,
      updated_at = excluded.updated_at
  `).run(safeDay, completed ? 1 : 0, new Date().toISOString());
  return {ok: true};
}

export function hashCacheKey(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export function readWebCache(queryHash: string): unknown | null {
  const db = openSqliteDatabase();
  if (!db) return null;
  const row = db
    .prepare('SELECT results_json, expires_at FROM web_cache WHERE query_hash = ?')
    .get(queryHash);
  if (!row) return null;
  if (Date.now() > Number(row.expires_at || 0)) {
    db.prepare('DELETE FROM web_cache WHERE query_hash = ?').run(queryHash);
    return null;
  }
  try {
    return JSON.parse(String(row.results_json));
  } catch {
    return null;
  }
}

export function writeWebCache(queryHash: string, results: unknown, ttlMs = 30 * 60_000): void {
  const db = openSqliteDatabase();
  if (!db) return;
  db.prepare(`
    INSERT INTO web_cache (query_hash, results_json, expires_at)
    VALUES (?, ?, ?)
    ON CONFLICT(query_hash) DO UPDATE SET
      results_json = excluded.results_json,
      expires_at = excluded.expires_at
  `).run(queryHash, JSON.stringify(results), Date.now() + ttlMs);
}

export function readAiCache(promptHash: string): {text: string; provider: string; model: string} | null {
  const db = openSqliteDatabase();
  if (!db) return null;
  const row = db
    .prepare('SELECT response_text, provider, model, expires_at FROM ai_cache WHERE prompt_hash = ?')
    .get(promptHash);
  if (!row) return null;
  if (Date.now() > Number(row.expires_at || 0)) {
    db.prepare('DELETE FROM ai_cache WHERE prompt_hash = ?').run(promptHash);
    return null;
  }
  return {
    text: String(row.response_text || ''),
    provider: String(row.provider || 'unknown'),
    model: String(row.model || 'unknown'),
  };
}

export function writeAiCache(
  promptHash: string,
  responseText: string,
  provider: string,
  model: string,
  ttlMs = 10 * 60_000
): void {
  const db = openSqliteDatabase();
  if (!db) return;
  db.prepare(`
    INSERT INTO ai_cache (prompt_hash, response_text, provider, model, expires_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(prompt_hash) DO UPDATE SET
      response_text = excluded.response_text,
      provider = excluded.provider,
      model = excluded.model,
      expires_at = excluded.expires_at
  `).run(promptHash, responseText, provider, model, Date.now() + ttlMs);
}

export function readRecipeImageCache(queryKey: string): {imageUrl: string; source: string} | null {
  const db = openSqliteDatabase();
  if (!db) return null;
  const row = db
    .prepare('SELECT image_url, source, expires_at FROM recipe_images WHERE query_key = ?')
    .get(queryKey.toLowerCase().trim());
  if (!row) return null;
  if (Date.now() > Number(row.expires_at || 0)) {
    db.prepare('DELETE FROM recipe_images WHERE query_key = ?').run(queryKey.toLowerCase().trim());
    return null;
  }
  return {
    imageUrl: String(row.image_url || ''),
    source: String(row.source || ''),
  };
}

export function writeRecipeImageCache(
  queryKey: string,
  imageUrl: string,
  source: string,
  ttlMs = 7 * 24 * 60 * 60_000
): void {
  const db = openSqliteDatabase();
  if (!db) return;
  db.prepare(`
    INSERT INTO recipe_images (query_key, image_url, source, expires_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(query_key) DO UPDATE SET
      image_url = excluded.image_url,
      source = excluded.source,
      expires_at = excluded.expires_at
  `).run(queryKey.toLowerCase().trim(), imageUrl.slice(0, 800), source.slice(0, 40), Date.now() + ttlMs);
}

export function saveRecipeReportToDb(input: {
  recipeId: string;
  title: string;
  reason?: string;
}): {ok: boolean} {
  const db = openSqliteDatabase();
  if (!db) return {ok: false};
  db.prepare(`
    INSERT INTO recipe_reports (recipe_id, title, reason, created_at)
    VALUES (?, ?, ?, ?)
  `).run(
    String(input.recipeId || '').slice(0, 120),
    String(input.title || '').slice(0, 180),
    String(input.reason || 'Reported inaccurate recipe').slice(0, 600),
    new Date().toISOString()
  );
  return {ok: true};
}
