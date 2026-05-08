export function parseRssItems(xml) {
  const items = [];
  const itemMatches = xml.matchAll(/<item\b[\s\S]*?<\/item>/gi);

  for (const match of itemMatches) {
    const item = match[0];
    const title = decodeHtml(stripCdata(tagValue(item, "title")));
    const link = decodeHtml(stripCdata(tagValue(item, "link")));
    const pubDate = decodeHtml(stripCdata(tagValue(item, "pubDate")));
    const description = decodeHtml(stripTags(stripCdata(tagValue(item, "description"))));
    const content = decodeHtml(stripTags(stripCdata(tagValue(item, "content:encoded"))));
    const guid = decodeHtml(stripCdata(tagValue(item, "guid")));

    if (title && link) {
      items.push({
        title,
        link,
        pubDate,
        description: description || content,
        guid
      });
    }
  }

  return items;
}

export function tagValue(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match ? match[1].trim() : "";
}

export function stripCdata(value) {
  return value.replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "").trim();
}

export function stripTags(value) {
  return value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

export function decodeHtml(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(Number.parseInt(code, 16)));
}

export function trimText(value, length) {
  const clean = String(value || "").replace(/\s+/g, " ").trim();
  if (clean.length <= length) return clean;
  return `${clean.slice(0, Math.max(0, length - 1)).trim()}…`;
}

export function dateMs(value) {
  const date = value ? new Date(value) : null;
  const time = date?.getTime();
  return Number.isFinite(time) ? time : 0;
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
