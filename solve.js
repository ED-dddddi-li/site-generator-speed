/**
 * makefun-site drop-in - reimplementation for speed
 */

export function run(input) {
  const { site, templates, files } = input;
  const output = {};
  const reports = [];
  const brokenLinks = new Set();

  // Sort files by path
  const sortedFiles = [...files].sort((a, b) => a.path.localeCompare(b.path));

  // Separate sources and static files
  const sources = [];
  const staticFiles = [];

  for (const file of sortedFiles) {
    if (file.path.endsWith('.md')) {
      sources.push({ ...file, content: file.content.replace(/\r\n/g, '\n').replace(/\r/g, '\n') });
    } else {
      staticFiles.push(file);
    }
  }

  // Parse templates
  const parsedTemplates = {};
  const templateNames = Object.keys(templates).sort();

  for (const name of templateNames) {
    try {
      parsedTemplates[name] = parseTemplate(templates[name]);
    } catch (e) {
      reports.push(`template "${name}": ${e.message}`);
    }
  }

  // Process sources
  const pages = [];
  const slugsByDir = { '__root__': new Set(['posts', 'tags', 'page']) };

  for (const source of sources) {
    // Check reserved dirs first
    if (source.path.startsWith('tags/') || source.path.startsWith('page/')) {
      reports.push(`refused ${source.path}: ${source.path.split('/')[0]}/ is the generator's own`);
      continue;
    }

    const page = parseFrontMatter(source, parsedTemplates, reports);
    if (!page) continue;

    // Assign slug
    const dir = page.isPost ? 'posts' : (source.path.includes('/') ? source.path.substring(0, source.path.lastIndexOf('/')) : '');
    const dirKey = dir || '__root__';
    if (!slugsByDir[dirKey]) slugsByDir[dirKey] = new Set();

    const baseSlug = page.slug || slugify(page.title);
    let slug = baseSlug;
    let n = 2;
    while (slugsByDir[dirKey].has(slug)) {
      slug = `${baseSlug}-${n++}`;
    }
    slugsByDir[dirKey].add(slug);
    page.slug = slug;

    // Build URL
    const base = site.base_url.replace(/\/+$/, '');
    const path = dir ? `${dir}/${slug}` : slug;
    page.url = `${base}/${path}/`;
    page.outputPath = `${path}/index.html`;
    page.sourcePath = source.path;

    pages.push(page);
  }

  // Render Markdown
  for (const page of pages) {
    page.content = renderMarkdown(page.body, page.sourcePath, pages, staticFiles, site.base_url, brokenLinks);
    page.excerpt = extractExcerpt(page.content);
    page.reading_minutes = Math.max(1, Math.ceil(countWords(page.body) / 200));
    page.toc = extractTOC(page.content);
  }

  // Build collections
  const posts = pages.filter(p => p.isPost).sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return a.slug.localeCompare(b.slug);
  });

  for (let i = 0; i < posts.length; i++) {
    posts[i].newer = i > 0 ? posts[i - 1] : null;
    posts[i].older = i < posts.length - 1 ? posts[i + 1] : null;
  }

  // Build tags
  const tagMap = new Map();
  for (const post of posts) {
    for (const tagName of post.tags) {
      const tagSlug = slugify(tagName);
      if (!tagMap.has(tagSlug)) {
        tagMap.set(tagSlug, { name: tagName, slug: tagSlug, posts: [] });
      }
      tagMap.get(tagSlug).posts.push(post);
    }
  }

  const tags = Array.from(tagMap.values()).sort((a, b) => {
    if (a.posts.length !== b.posts.length) return b.posts.length - a.posts.length;
    return a.slug.localeCompare(b.slug);
  });

  const base = site.base_url.replace(/\/+$/, '');
  for (const tag of tags) {
    tag.url = `${base}/tags/${tag.slug}/`;
    tag.count = tag.posts.length;
  }

  // Link page tags to tag objects
  for (const page of pages) {
    page.tagsWithUrls = page.tags.map(name => {
      const tag = tags.find(t => t.slug === slugify(name));
      return tag ? { name, slug: tag.slug, url: tag.url } : { name, slug: slugify(name), url: '' };
    });
  }

  const recent = posts.slice(0, site.recent).map(toCard);
  const globalContext = {
    site: { title: site.title, base_url: base },
    tags: tags.map(t => ({ name: t.name, slug: t.slug, url: t.url, count: t.count })),
    recent
  };

  // Render pages
  for (const page of pages) {
    const layout = page.layout || (page.isPost ? 'post' : 'page');
    if (!parsedTemplates[layout]) continue;

    const context = {
      ...globalContext,
      page: {
        ...toCard(page),
        slug: page.slug,
        content: page.content,
        toc: page.toc,
        newer: page.newer ? toNavLink(page.newer) : null,
        older: page.older ? toNavLink(page.older) : null,
        is_post: page.isPost
      }
    };

    output[page.outputPath] = renderTemplate(parsedTemplates[layout], context, parsedTemplates);
  }

  // Render index pages
  if (parsedTemplates.index) {
    const perPage = site.per_page;
    const totalPages = Math.max(1, Math.ceil(posts.length / perPage));

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      const start = (pageNum - 1) * perPage;
      const pagePosts = posts.slice(start, start + perPage).map(toCard);

      const context = {
        ...globalContext,
        posts: pagePosts,
        pager: {
          number: pageNum,
          total: totalPages,
          url: pageNum === 1 ? `${base}/` : `${base}/page/${pageNum}/`,
          newer_url: pageNum > 1 ? (pageNum === 2 ? `${base}/` : `${base}/page/${pageNum - 1}/`) : '',
          older_url: pageNum < totalPages ? `${base}/page/${pageNum + 1}/` : ''
        }
      };

      const path = pageNum === 1 ? 'index.html' : `page/${pageNum}/index.html`;
      output[path] = renderTemplate(parsedTemplates.index, context, parsedTemplates);
    }
  }

  // Render tag pages
  if (parsedTemplates.tag) {
    for (const tag of tags) {
      const context = {
        ...globalContext,
        tag: {
          name: tag.name,
          slug: tag.slug,
          url: tag.url,
          count: tag.count,
          posts: tag.posts.map(toCard)
        }
      };
      output[`tags/${tag.slug}/index.html`] = renderTemplate(parsedTemplates.tag, context, parsedTemplates);
    }
  }

  // Render tags index
  if (parsedTemplates.tags) {
    output['tags/index.html'] = renderTemplate(parsedTemplates.tags, globalContext, parsedTemplates);
  }

  // Add static files
  for (const file of staticFiles) {
    if (!output[file.path]) {
      output[file.path] = file.content;
    } else {
      reports.push(`shadowed ${file.path}: a built page has its path`);
    }
  }

  // Build report
  const pageCount = pages.filter(p => !p.isPost).length;
  const staticCount = staticFiles.filter(f => output[f.path] === f.content).length;

  // Add deduplicated broken links to reports
  for (const link of Array.from(brokenLinks).sort()) {
    reports.push(link);
  }

  reports.push(`built ${pageCount} pages, ${posts.length} posts, ${tags.length} tags and ${staticCount} static files`);

  output['build-report.txt'] = reports.sort().join('\n') + '\n';

  return output;
}

function parseFrontMatter(source, templates, reports) {
  const lines = source.content.split('\n');

  if (lines[0] !== '---') {
    reports.push(`refused ${source.path}: no front matter`);
    return null;
  }

  let closeIdx = lines.indexOf('---', 1);
  if (closeIdx === -1) {
    reports.push(`refused ${source.path}: the front matter is not closed`);
    return null;
  }

  const fm = {};
  for (let i = 1; i < closeIdx; i++) {
    const line = lines[i];
    if (/^[\s\t]*$/.test(line) || line.trim().startsWith('#')) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1 || colonIdx === 0 || line[colonIdx + 1] !== ' ') {
      reports.push(`refused ${source.path}: line ${i} is not "key: value"`);
      return null;
    }

    const key = line.substring(0, colonIdx);
    const value = line.substring(colonIdx + 2).replace(/[\s\t]+$/, '');

    if (!/^[a-z_]+$/.test(key)) {
      reports.push(`refused ${source.path}: line ${i} is not "key: value"`);
      return null;
    }

    if (fm[key] !== undefined) {
      reports.push(`refused ${source.path}: key "${key}" is given twice`);
      return null;
    }

    if (value === '') {
      reports.push(`refused ${source.path}: key "${key}" has no value`);
      return null;
    }

    try {
      if (key === 'title' || key === 'summary') {
        fm[key] = parseString(value);
      } else if (key === 'date') {
        fm[key] = parseDate(value);
      } else if (key === 'tags') {
        fm[key] = parseTags(value);
      } else if (key === 'draft') {
        if (value !== 'true' && value !== 'false') throw new Error('must be true or false');
        fm[key] = value === 'true';
      } else if (key === 'layout') {
        if (!/^[a-z0-9-]+$/.test(value)) throw new Error('invalid layout');
        fm[key] = value;
      } else if (key === 'slug') {
        if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) || value.length > 64) throw new Error('invalid slug');
        fm[key] = value;
      } else {
        reports.push(`refused ${source.path}: unknown key "${key}"`);
        return null;
      }
    } catch (e) {
      reports.push(`refused ${source.path}: key "${key}" ${e.message}`);
      return null;
    }
  }

  if (!fm.title) {
    reports.push(`refused ${source.path}: no title`);
    return null;
  }

  if (fm.draft) {
    reports.push(`draft ${source.path}`);
    return null;
  }

  const isPost = source.path.startsWith('posts/');
  if (isPost && !fm.date) {
    reports.push(`refused ${source.path}: no date`);
    return null;
  }

  const layout = fm.layout || (isPost ? 'post' : 'page');
  if (!templates[layout]) {
    reports.push(`refused ${source.path}: layout not found`);
    return null;
  }

  return {
    title: fm.title,
    summary: fm.summary || '',
    date: fm.date || '',
    date_long: fm.date ? formatDateLong(fm.date) : '',
    tags: fm.tags || [],
    layout: fm.layout,
    slug: fm.slug,
    body: lines.slice(closeIdx + 1).join('\n'),
    isPost
  };
}

function parseString(s) {
  if (s.startsWith('"')) {
    if (!s.endsWith('"')) throw new Error('unterminated quote');
    let result = '';
    for (let i = 1; i < s.length - 1; i++) {
      if (s[i] === '\\' && i + 1 < s.length - 1) {
        if (s[i + 1] === '\\' || s[i + 1] === '"') {
          result += s[++i];
          continue;
        }
      }
      result += s[i];
    }
    return result;
  }
  // Bare string: must not open on " or [
  if (s.startsWith('[')) {
    throw new Error('a bare string opens on [');
  }
  return s;
}

function parseDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error('must be YYYY-MM-DD');
  const [y, m, d] = s.split('-').map(Number);
  if (y < 1970 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) throw new Error('date out of range');
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
    throw new Error('invalid date');
  }
  return s;
}

function parseTags(s) {
  if (!s.startsWith('[') || !s.endsWith(']')) throw new Error('must be [a, b, c]');
  const inner = s.slice(1, -1).trim();
  if (inner === '') return [];

  const tags = inner.split(',').map(t => t.trim());
  for (const tag of tags) {
    if (!tag || /["[\]]/.test(tag)) throw new Error('invalid tag');
  }

  const seen = new Set();
  const result = [];
  for (const tag of tags) {
    const slug = slugify(tag);
    if (!seen.has(slug)) {
      seen.add(slug);
      result.push(tag);
    }
  }
  return result;
}

function formatDateLong(s) {
  const [y, m, d] = s.split('-').map(Number);
  const months = ['January', 'February', 'March', 'April', 'May', 'June',
                  'July', 'August', 'September', 'October', 'November', 'December'];
  return `${d} ${months[m - 1]} ${y}`;
}

function slugify(text) {
  let s = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  s = s.slice(0, 64).replace(/-$/, '');
  return s || 'untitled';
}

function htmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function renderMarkdown(md, sourcePath, pages, staticFiles, baseUrl, brokenLinks) {
  const lines = md.split('\n');
  const blocks = [];
  const usedIds = new Set();
  let i = 0;

  while (i < lines.length) {
    if (/^\s*$/.test(lines[i])) {
      i++;
      continue;
    }

    const line = lines[i];

    // Fence
    if (/^```[a-zA-Z0-9_+\-]*[\s\t]*$/.test(line)) {
      const lang = line.match(/^```([a-zA-Z0-9_+\-]*)/)[1];
      const bodyLines = [];
      i++;
      while (i < lines.length && !/^```[\s\t]*$/.test(lines[i])) {
        bodyLines.push(htmlEscape(lines[i]) + '\n');
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(`<pre><code${lang ? ` class="language-${lang}"` : ''}>${bodyLines.join('')}</code></pre>`);
      continue;
    }

    // Heading
    const hMatch = line.match(/^(#{1,6})[\s\t]+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const text = hMatch[2].replace(/[\s\t]+$/, '');
      let id = slugify(text);
      if (usedIds.has(id)) {
        let n = 2;
        while (usedIds.has(`${id}-${n}`)) n++;
        id = `${id}-${n}`;
      }
      usedIds.add(id);
      blocks.push(`<h${level} id="${id}">${renderInline(text, sourcePath, pages, staticFiles, baseUrl, brokenLinks)}</h${level}>`);
      i++;
      continue;
    }

    // Thematic break
    if (/^(---|\*\*\*)[\s\t]*$/.test(line)) {
      blocks.push('<hr>');
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('>')) {
      const qLines = [];
      while (i < lines.length && lines[i].startsWith('>')) {
        const content = lines[i].slice(1).replace(/^ /, '').trim();
        if (content) qLines.push(content);
        i++;
      }
      if (qLines.length > 0) {
        blocks.push(`<blockquote>\n<p>${renderInline(qLines.join('\n'), sourcePath, pages, staticFiles, baseUrl, brokenLinks)}</p>\n</blockquote>`);
      } else {
        blocks.push('<blockquote>\n</blockquote>');
      }
      continue;
    }

    // List
    const isBullet = /^[-*] /.test(line);
    const ordMatch = line.match(/^(\d+)\. /);

    if (isBullet || ordMatch) {
      const items = [];
      const startNum = ordMatch ? parseInt(ordMatch[1]) : null;

      while (i < lines.length) {
        const isBulletLine = /^[-*] /.test(lines[i]);
        const isOrdLine = /^\d+\. /.test(lines[i]);

        if ((isBullet && isBulletLine) || (!isBullet && isOrdLine)) {
          const content = lines[i].replace(/^([-*]|\d+)\. /, '');
          const itemLines = [content];
          i++;

          while (i < lines.length && /^  \S/.test(lines[i])) {
            itemLines.push(lines[i].trim());
            i++;
          }

          items.push(renderInline(itemLines.join('\n'), sourcePath, pages, staticFiles, baseUrl, brokenLinks));
        } else {
          break;
        }
      }

      if (isBullet) {
        blocks.push(`<ul>\n${items.map(it => `<li>${it}</li>`).join('\n')}\n</ul>`);
      } else {
        blocks.push(`<ol${startNum !== 1 ? ` start="${startNum}"` : ''}>\n${items.map(it => `<li>${it}</li>`).join('\n')}\n</ol>`);
      }
      continue;
    }

    // Paragraph
    const pLines = [];
    while (i < lines.length) {
      const l = lines[i];
      if (/^\s*$/.test(l) || /^```/.test(l) || /^#{1,6}[\s\t]/.test(l) || /^(---|\*\*\*)[\s\t]*$/.test(l)) break;
      pLines.push(l.trim());
      i++;
    }

    if (pLines.length > 0) {
      blocks.push(`<p>${renderInline(pLines.join('\n'), sourcePath, pages, staticFiles, baseUrl, brokenLinks)}</p>`);
    }
  }

  return blocks.join('\n') + '\n';
}

function renderInline(text, sourcePath, pages, staticFiles, baseUrl, brokenLinks) {
  let result = '';
  let i = 0;

  while (i < text.length) {
    // Escape
    if (text[i] === '\\' && i + 1 < text.length && '\\`*_[]()#+-.!>'.includes(text[i + 1])) {
      result += htmlEscape(text[i + 1]);
      i += 2;
      continue;
    }

    // Code
    if (text[i] === '`') {
      const close = text.indexOf('`', i + 1);
      if (close > i + 1) {
        result += `<code>${htmlEscape(text.slice(i + 1, close))}</code>`;
        i = close + 1;
        continue;
      }
    }

    // Strong
    if (text.slice(i, i + 2) === '**') {
      let j = i + 2;
      let found = false;
      while (j < text.length - 1) {
        if (text[j] === '\\' && j + 1 < text.length && text[j + 1] === '*') {
          j += 2;
        } else if (text.slice(j, j + 2) === '**') {
          if (j > i + 2) {
            result += `<strong>${renderInline(text.slice(i + 2, j), sourcePath, pages, staticFiles, baseUrl, brokenLinks)}</strong>`;
            i = j + 2;
            found = true;
          }
          break;
        } else {
          j++;
        }
      }
      if (found) continue;
      result += htmlEscape('**');
      i += 2;
      continue;
    }

    // Emphasis
    if (text[i] === '*' && (i === 0 || text[i - 1] !== '*') && (i + 1 >= text.length || text[i + 1] !== '*')) {
      let j = i + 1;
      let found = false;
      while (j < text.length) {
        if (text[j] === '\\' && j + 1 < text.length && text[j + 1] === '*') {
          j += 2;
        } else if (text[j] === '*' && (j === 0 || text[j - 1] !== '*') && (j + 1 >= text.length || text[j + 1] !== '*')) {
          if (j > i + 1) {
            result += `<em>${renderInline(text.slice(i + 1, j), sourcePath, pages, staticFiles, baseUrl, brokenLinks)}</em>`;
            i = j + 1;
            found = true;
          }
          break;
        } else {
          j++;
        }
      }
      if (found) continue;
    }

    // Link
    if (text[i] === '[') {
      let j = i + 1;
      while (j < text.length && text[j] !== ']') {
        if (text[j] === '\\' && j + 1 < text.length && text[j + 1] === ']') j += 2;
        else j++;
      }

      if (j < text.length && text[j] === ']' && j + 1 < text.length && text[j + 1] === '(') {
        const targetEnd = text.indexOf(')', j + 2);
        if (targetEnd > j + 2) {
          const target = text.slice(j + 2, targetEnd);
          if (target && !/\s/.test(target)) {
            const linkText = renderInline(text.slice(i + 1, j), sourcePath, pages, staticFiles, baseUrl, brokenLinks);
            const href = resolveLink(target, sourcePath, pages, staticFiles, baseUrl, brokenLinks);
            result += `<a href="${htmlEscape(href)}">${linkText}</a>`;
            i = targetEnd + 1;
            continue;
          }
        }
      }
    }

    result += htmlEscape(text[i]);
    i++;
  }

  return result;
}

function resolveLink(target, sourcePath, pages, staticFiles, baseUrl, brokenLinks) {
  if (/^(https?:|mailto:|#|\/)/.test(target)) return target;

  const sourceDir = sourcePath.includes('/') ? sourcePath.substring(0, sourcePath.lastIndexOf('/')) : '';
  const [path, frag] = target.split('#');

  const parts = sourceDir ? sourceDir.split('/') : [];
  for (const part of path.split('/')) {
    if (part === '.') continue;
    if (part === '..') { if (parts.length > 0) parts.pop(); }
    else parts.push(part);
  }
  const resolved = parts.join('/');

  const page = pages.find(p => p.sourcePath === resolved + '.md');
  if (page) return page.url + (frag ? '#' + frag : '');

  if (staticFiles.some(f => f.path === resolved)) {
    return `${baseUrl.replace(/\/+$/, '')}/${resolved}${frag ? '#' + frag : ''}`;
  }

  brokenLinks.add(`broken-link ${sourcePath} -> ${target}`);
  return target;
}

function extractExcerpt(html) {
  const m = html.match(/<p>(.*?)<\/p>/s);
  return m ? m[1] : '';
}

function countWords(text) {
  return text.split(/\s+/).filter(w => w).length;
}

function extractTOC(html) {
  const toc = [];
  const re = /<h([23]) id="([^"]+)">(.*?)<\/h[23]>/g;
  let m;
  while ((m = re.exec(html))) {
    toc.push({ level: parseInt(m[1]), id: m[2], html: m[3] });
  }
  return toc;
}

function toCard(page) {
  return {
    title: page.title,
    url: page.url,
    date: page.date,
    date_long: page.date_long,
    summary: page.summary,
    excerpt: page.excerpt || '',
    reading_minutes: page.reading_minutes || 1,
    tags: (page.tagsWithUrls || [])
  };
}

function toNavLink(page) {
  return {
    title: page.title,
    url: page.url,
    date: page.date,
    date_long: page.date_long
  };
}

// Template parser

function parseTemplate(src) {
  const tokens = [];
  let i = 0;

  while (i < src.length) {
    const nextOpen = src.indexOf('{', i);

    if (nextOpen === -1) {
      if (i < src.length) tokens.push({ type: 'text', value: src.slice(i) });
      break;
    }

    if (nextOpen > i) tokens.push({ type: 'text', value: src.slice(i, nextOpen) });

    if (src[nextOpen + 1] === '{') {
      const isRaw = src[nextOpen + 2] === '{';
      const start = isRaw ? nextOpen + 3 : nextOpen + 2;
      const closeTag = isRaw ? '}}}' : '}}';
      const end = src.indexOf(closeTag, start);
      if (end === -1) throw new Error('unclosed variable');

      const path = src.slice(start, end).trim().split('.');
      for (const p of path) {
        if (!/^[a-zA-Z_]\w*$/.test(p)) throw new Error('invalid path');
      }

      tokens.push({ type: isRaw ? 'raw' : 'var', path });
      i = end + closeTag.length;
    } else if (src[nextOpen + 1] === '%') {
      const end = src.indexOf('%}', nextOpen + 2);
      if (end === -1) throw new Error('unclosed tag');

      const content = src.slice(nextOpen + 2, end).trim();

      const lineStart = src.lastIndexOf('\n', nextOpen) + 1;
      const lineEnd = src.indexOf('\n', end + 2);
      const alone = /^[\s\t]*\{%.*%\}[\s\t]*$/.test(src.slice(lineStart, lineEnd === -1 ? src.length : lineEnd));

      if (content.startsWith('for ')) {
        const m = content.match(/^for (\w+) in ([\w.]+)$/);
        if (!m) throw new Error('bad for');
        tokens.push({ type: 'for', var: m[1], path: m[2].split('.'), alone });
      } else if (content === 'endfor') {
        tokens.push({ type: 'endfor', alone });
      } else if (content.startsWith('if ')) {
        const neg = content.startsWith('if not ');
        const pathStr = neg ? content.slice(7) : content.slice(3);
        tokens.push({ type: 'if', path: pathStr.split('.'), neg, alone });
      } else if (content === 'else') {
        tokens.push({ type: 'else', alone });
      } else if (content === 'endif') {
        tokens.push({ type: 'endif', alone });
      } else if (content.startsWith('include ')) {
        const m = content.match(/^include "([^"]+)"$/);
        if (!m) throw new Error('bad include');
        tokens.push({ type: 'include', name: m[1], alone });
      } else {
        throw new Error('unknown tag');
      }

      i = end + 2;
      if (alone && src[i] === '\n') i++;
    } else {
      tokens.push({ type: 'text', value: src[nextOpen] });
      i = nextOpen + 1;
    }
  }

  return tokens;
}

function renderTemplate(tokens, ctx, templates, depth = 0) {
  if (depth > 8) return '';

  let out = '';
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];

    if (tok.type === 'text') {
      out += tok.value;
      i++;
    } else if (tok.type === 'var') {
      out += htmlEscape(formatVal(resolve(tok.path, ctx)));
      i++;
    } else if (tok.type === 'raw') {
      out += formatVal(resolve(tok.path, ctx));
      i++;
    } else if (tok.type === 'for') {
      let d = 1, end = i + 1;
      while (end < tokens.length && d > 0) {
        if (tokens[end].type === 'for') d++;
        if (tokens[end].type === 'endfor') d--;
        end++;
      }

      const body = tokens.slice(i + 1, end - 1);
      const arr = resolve(tok.path, ctx);

      if (Array.isArray(arr)) {
        for (let idx = 0; idx < arr.length; idx++) {
          const loopCtx = {
            ...ctx,
            [tok.var]: arr[idx],
            loop: {
              index: idx + 1,
              first: idx === 0,
              last: idx === arr.length - 1,
              length: arr.length
            }
          };
          out += renderTemplate(body, loopCtx, templates, depth);
        }
      }

      i = end;
    } else if (tok.type === 'if') {
      let d = 1, elseIdx = -1, end = i + 1;

      while (end < tokens.length && d > 0) {
        if (tokens[end].type === 'if') d++;
        if (tokens[end].type === 'endif') {
          d--;
          if (d === 0) break;
        }
        if (tokens[end].type === 'else' && d === 1 && elseIdx === -1) elseIdx = end;
        end++;
      }

      const val = resolve(tok.path, ctx);
      const cond = tok.neg ? !truthy(val) : truthy(val);

      if (cond) {
        out += renderTemplate(tokens.slice(i + 1, elseIdx === -1 ? end : elseIdx), ctx, templates, depth);
      } else if (elseIdx !== -1) {
        out += renderTemplate(tokens.slice(elseIdx + 1, end), ctx, templates, depth);
      }

      i = end + 1;
    } else if (tok.type === 'include') {
      if (templates[tok.name]) {
        out += renderTemplate(templates[tok.name], ctx, templates, depth + 1);
      }
      i++;
    } else {
      i++;
    }
  }

  return out;
}

function resolve(path, ctx) {
  let val = ctx;
  for (const name of path) {
    if (name === 'loop' && ctx.loop) {
      val = ctx.loop;
    } else if (val && typeof val === 'object' && Object.prototype.hasOwnProperty.call(val, name)) {
      val = val[name];
    } else {
      return undefined;
    }
  }
  return val;
}

function truthy(v) {
  return !(v === undefined || v === null || v === false || v === '' || v === 0 || (Array.isArray(v) && v.length === 0));
}

function formatVal(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return v.map(formatVal).join(', ');
  return '';
}
