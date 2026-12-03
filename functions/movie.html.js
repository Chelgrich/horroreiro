import {
  createMovieHtmlResponse,
  createMovieSlugRedirect,
  fetchMovieBySlugOrId,
  fetchMovieRedirectSlug,
  isSocialPreviewCrawler
} from './_seo-utils.js';
import { fetchNoStoreAsset } from './_response-utils.js';

export async function onRequestGet(context) {
  const { env, request } = context;
  const url = new URL(request.url);
  const slug = url.searchParams.get('slug') || '';
  const id = url.searchParams.get('id') || '';

  if (!slug && !id) {
    return fetchNoStoreAsset(env, request, '/movie.html');
  }

  let movie = null;

  try {
    movie = await fetchMovieBySlugOrId(env, { slug, id, forDocument: !isSocialPreviewCrawler(request) });
    const currentSlug = movie?.slug || (!movie && await fetchMovieRedirectSlug(env, slug));
    if (currentSlug) return createMovieSlugRedirect(request, currentSlug, { legacy: true });
  } catch (error) {
    console.error('Legacy movie SEO route failed:', error);
    return fetchNoStoreAsset(env, request, '/movie.html');
  }

  return createMovieHtmlResponse({
    env,
    request,
    movie,
    status: movie ? 200 : 404
  });
}
