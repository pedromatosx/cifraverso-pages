import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';

const CIFRA_CLUB_BASE_URL = 'https://www.cifraclub.com.br';
const OUT_DIR = path.resolve(process.cwd(), 'top');

const GENRES = [
  '', 'sertanejo', 'gospelreligioso', 'mpb', 'rock', 'pagode', 'samba', 'forro', 'pop',
  'bossa-nova', 'reggae', 'funk', 'axe', 'romantico', 'infantil',
];

const RESERVED_PATHS = new Set([
  'estilos', 'blog', 'explorar', 'mais-acessadas', 'videos', 'academy', 'assine', 'novidades',
  'afinador', 'metronomo', 'dicionario-de-acordes', 'enviar', 'pedir-videoaula', 'aulas', 'cursos',
  'listas', 'busca', 'pro', 'termos', 'privacidade', 'ajuda', 'contato', 'sobre', 'app', 'artistas',
  'letras', 'top', 'treino', 'lista', 'usuario', 'perfil', 'login', 'cadastro', 'favoritos',
]);

const NON_SONG_SLUGS = new Set([
  'discografia', 'fotos', 'videos', 'letras', 'musicas', 'cifras', 'tabs', 'biografia',
  'simplificada', 'mais-acessadas', 'favoritos',
]);

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
};

function cleanTopField(value) {
  const collapsed = String(value || '').replace(/\s+/g, ' ').trim();
  const wrapped = collapsed.match(/^\(\s*([^()]+?)\s*\)$/);
  return (wrapped ? wrapped[1] : collapsed).trim();
}

function isNoiseTopText(value) {
  const s = String(value || '').trim();
  if (!s) return true;
  if (/^op[cç][oõ]es$/i.test(s)) return true;
  if (/^[\s()[\]{}.,:;!?/\\|–—·•+\-*_~]+$/.test(s)) return true;
  if (/^\d[\d.,]*\s*(?:exibi[cç][oõ]es|acessos|views)?$/i.test(s)) return true;
  return false;
}

function parseTopPageHtml(html) {
  const $ = cheerio.load(html);
  $('script, style, noscript').remove();

  const songRegex =
    /^(?:https?:\/\/(?:www\.)?cifraclub\.com\.br)?\/([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)\/?$/;
  const artistRegex = /^(?:https?:\/\/(?:www\.)?cifraclub\.com\.br)?\/([a-z0-9][a-z0-9-]*)\/?$/;

  const artists = [];
  const songs = [];
  const seenArtists = new Set();
  const seenSongs = new Set();

  const textsOf = (el) =>
    $(el)
      .find('*')
      .addBack()
      .contents()
      .filter((_, node) => node.type === 'text')
      .map((_, node) => $(node).text().replace(/\s+/g, ' ').trim())
      .get()
      .filter(Boolean);

  $('a[href]').each((_, el) => {
    if ($(el).closest('header, nav, footer').length > 0) return;
    const href = $(el).attr('href') || '';

    const artistMatch = href.match(artistRegex);
    if (artistMatch) {
      const slug = artistMatch[1];
      const img = $(el).find('img').first().attr('src') || '';
      if (seenArtists.has(slug) || RESERVED_PATHS.has(slug) || !/^https:\/\//.test(img)) return;
      const rawTexts = textsOf(el);
      const name = rawTexts.find((t) => !isNoiseTopText(t) && !/exibi[cç]/i.test(t));
      if (!name) return;
      const viewsText = rawTexts.find((t) => /exibi[cç]/i.test(t)) || '';
      const views = Number(viewsText.replace(/[^\d]/g, '')) || undefined;
      seenArtists.add(slug);
      artists.push({
        id: `artist-${slug}`,
        name: cleanTopField(name),
        slug,
        url: `${CIFRA_CLUB_BASE_URL}/${slug}/`,
        imageUrl: img,
        views,
      });
      return;
    }

    const songMatch = href.match(songRegex);
    if (!songMatch) return;
    const [, artistSlug, songSlug] = songMatch;
    const key = `${artistSlug}/${songSlug}`;
    if (seenSongs.has(key) || RESERVED_PATHS.has(artistSlug) || NON_SONG_SLUGS.has(songSlug)) return;
    const rawTexts = textsOf(el);
    let rank;
    const texts = [];
    for (const t of rawTexts) {
      if (rank === undefined && texts.length === 0 && /^\d{1,3}$/.test(t)) {
        rank = Number(t);
        continue;
      }
      if (isNoiseTopText(t)) continue;
      texts.push(t);
    }
    if (texts.length < 2) return;
    const title = cleanTopField(texts[0]);
    const artist = cleanTopField(texts[texts.length - 1]);
    if (!title || !artist) return;
    seenSongs.add(key);
    songs.push({
      id: `${artistSlug}-${songSlug}`,
      title,
      artist,
      url: `${CIFRA_CLUB_BASE_URL}/${artistSlug}/${songSlug}/`,
      source: 'Cifra Club',
      artistSlug,
      songSlug,
      rank,
    });
  });

  const photoBySlug = new Map(artists.map((a) => [a.slug, a.imageUrl]));
  const rankedSongs = songs.slice(0, 50).map((song, idx) => ({
    ...song,
    rank: song.rank ?? idx + 1,
    imageUrl: photoBySlug.get(song.artistSlug),
  }));

  return { songs: rankedSongs, artists: artists.slice(0, 30) };
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const generatedAt = new Date().toISOString();
  let ok = 0;

  for (const slug of GENRES) {
    const label = slug || 'todos';
    const url = `${CIFRA_CLUB_BASE_URL}/mais-acessadas/${slug ? `${slug}/` : ''}`;
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      const page = parseTopPageHtml(html);
      if (page.songs.length === 0) throw new Error('Lista vazia');
      const payload = {
        source: 'Cifra Club',
        genre: slug,
        generatedAt,
        songs: page.songs,
        artists: page.artists,
      };
      const filePath = path.join(OUT_DIR, `${label}.json`);
      const tempPath = `${filePath}.tmp`;
      await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      await rename(tempPath, filePath);
      ok++;
      console.log(`[ok] ${label}: ${page.songs.length} músicas, ${page.artists.length} artistas`);
    } catch (err) {
      console.warn(`[skip] ${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  console.log(`Finalizado: ${ok}/${GENRES.length} estilos atualizados.`);
}

main();
