const MIME_BY_EXT = {
  html: 'text/html', htm: 'text/html', xhtml: 'application/xhtml+xml',
  css: 'text/css',
  js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript',
  json: 'application/json', map: 'application/json',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', vtt: 'text/vtt',
  xml: 'application/xml', rss: 'application/rss+xml', atom: 'application/atom+xml',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon',
  bmp: 'image/bmp', cur: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject', ttc: 'font/collection',
  mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg',
  m4a: 'audio/mp4', flac: 'audio/flac', aac: 'audio/aac', opus: 'audio/opus',
  pdf: 'application/pdf',
  zip: 'application/zip', gz: 'application/gzip', tgz: 'application/gzip',
  tar: 'application/x-tar', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
  wasm: 'application/wasm',
  webmanifest: 'application/manifest+json', manifest: 'application/manifest+json',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  rtf: 'application/rtf', odt: 'application/vnd.oasis.opendocument.text',
  epub: 'application/epub+zip',
};

export function mimeForPath(p) {
  const seg = String(p).split('/').pop() || '';
  const dot = seg.lastIndexOf('.');
  if (dot > 0) {
    const ext = seg.slice(dot + 1).toLowerCase();
    if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  }
  return 'application/octet-stream';
}

/** Split a Content-Type header into { type, charset }. */
export function parseContentType(header) {
  const raw = String(header || '').trim();
  if (!raw) return { type: '', charset: '' };
  const parts = raw.split(';');
  const type = (parts[0] || '').trim().toLowerCase();
  let charset = '';
  for (const p of parts.slice(1)) {
    const m = /^\s*charset\s*=\s*"?([^";]+)"?/i.exec(p);
    if (m) charset = m[1].trim().toLowerCase();
  }
  return { type, charset };
}

export function isHtmlType(t) {
  return t === 'text/html' || t === 'application/xhtml+xml';
}

export function isCssType(t) {
  return t === 'text/css';
}

export function isSvgType(t) {
  return t === 'image/svg+xml';
}

export function isJsonType(t) {
  return t === 'application/json' || t === 'application/manifest+json' ||
    t === 'application/ld+json' || t === 'application/webmanifest' ||
    /\+json$/.test(t || '');
}

export function isJsType(t) {
  return /^(text|application)\/(x-)?(javascript|ecmascript)$/.test(t || '') ||
    t === 'module';
}

/** Last-resort HTML sniffing for servers that send no/bad content types. */
export function sniffHtml(buf) {
  const head = buf.subarray(0, 2048).toString('latin1');
  return /^\s*(<!doctype\s+html|<html|<head|<body|<meta|<title|<link|<script|<style|<div|<span|<section|<article|<nav|<header|<footer|<main|<h1|<h2|<h3|<p|<a\s|<img|<table|<form|<center|<font|<svg|<iframe|<noscript|<ul|<ol|<li|<figure|<blockquote|<video|<audio|<picture|<template|<dialog|<details|<summary|<button|<input|<select|<textarea|<pre|<code|<strong|<em|<b\s|<i\s)/i.test(head);
}

/** Decide a file's content type from headers, path, and content. */
export function typeFor(buf, headerType, path) {
  if (headerType && headerType !== 'application/octet-stream') return headerType;
  const byPath = mimeForPath(path);
  if (byPath !== 'application/octet-stream') return byPath;
  if (sniffHtml(buf)) return 'text/html';
  return headerType || 'application/octet-stream';
}

const TEXTUAL = /^(text\/|application\/(json|xml|javascript|ecmascript|manifest\+json|webmanifest|rss\+xml|atom\+xml)|image\/svg\+xml)/;

export function isTextType(type) {
  return TEXTUAL.test(String(type || ''));
}

/**
 * Text files we rewrite after the crawl so every reference points at a
 * local file. HTML/CSS/SVG get structural rewriting; JS/JSON get a
 * conservative absolute-URL replacement pass.
 */
export function isRewritable(type, path) {
  if (isHtmlType(type) || isCssType(type) || isSvgType(type)) return true;
  if (isJsType(type) || isJsonType(type)) return true;
  const seg = String(path || '').split('/').pop() || '';
  return /\.(css|svg|js|mjs|cjs|json|webmanifest)$/i.test(seg);
}

/** Decode bytes using the declared charset, falling back to utf-8. */
export function decodeBuf(buf, charset) {
  if (!charset || /^(utf-?8|us-ascii|ascii)$/i.test(charset)) return buf.toString('utf8');
  try {
    return new TextDecoder(charset, { fatal: false }).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

/** Content-Type we send for a stored file (adds utf-8 for textual types). */
export function withCharset(type) {
  const t = String(type || 'application/octet-stream');
  if (/charset=/i.test(t)) return t;
  if (/^(text\/|image\/svg\+xml|application\/(json|xml|javascript|ecmascript|manifest\+json|webmanifest|rss\+xml|atom\+xml))/.test(t)) {
    return t + '; charset=utf-8';
  }
  return t;
}
