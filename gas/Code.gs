/**
 * 書籍Audio LINEボット
 * 「書籍」→ 一覧 → 書籍名を送る → 章ごとの再生ボタン（続きから再開つき）
 *
 * スクリプトプロパティ（プロジェクトの設定 > スクリプト プロパティ）に入れるもの
 *   LINE_TOKEN : チャネルアクセストークン（長期）
 *   PAGES_URL  : https://ユーザー名.github.io/リポジトリ名/
 *   WEBAPP_URL : デプロイ後の https://script.google.com/macros/s/.../exec
 * WEBHOOK_KEY と USER_SECRET は setup() が自動で作ります。
 */
const COLOR = '#B5281C';
const LIST_WORDS = ['書籍', '書籍一覧', '本棚', '一覧'];

/** 設定を確認し、値がそろっていれば LINE に Webhook URL を登録する（合言葉はログに出さない） */
function setup() {
  const p = PropertiesService.getScriptProperties();
  ['WEBHOOK_KEY', 'USER_SECRET'].forEach(k => {
    if (!p.getProperty(k)) p.setProperty(k, (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  });
  ['LINE_TOKEN', 'PAGES_URL', 'WEBAPP_URL'].forEach(k => {
    if (!p.getProperty(k)) console.log('未設定です: ' + k);
  });
  const url = p.getProperty('WEBAPP_URL');
  if (url && p.getProperty('LINE_TOKEN')) registerWebhook_(url + '?key=' + p.getProperty('WEBHOOK_KEY'));
  if (p.getProperty('PAGES_URL')) console.log('読み込めた書籍: ' + fetchJson_('books.json').map(b => b.title).join(' / '));
  if (p.getProperty('LINE_TOKEN') && p.getProperty('PAGES_URL')) checkMessages_();
}

/** 送信はせず、返信の形式がLINEの仕様に合うかだけを確かめる */
function checkMessages_() {
  const books = fetchJson_('books.json'), dummy = 'x'.repeat(43);
  const list = [['一覧', [listMessage_(books, '聴きたい本を選んでください')]]];
  books.forEach(b => list.push([b.title, [bookMessage_(b.id, dummy)]], [b.title + ' 音声', talkAudio_(b.id, 1)]));
  list.forEach(x => {
    const r = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/validate/reply', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + prop_('LINE_TOKEN') }, payload: JSON.stringify({ messages: x[1] })
    });
    console.log('形式チェック ' + x[0] + ': ' + (r.getResponseCode() === 200 ? 'OK' : r.getContentText()));
  });
}

function registerWebhook_(endpoint) {
  const call = (method, path, body) => {
    const o = { method: method, contentType: 'application/json', muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + prop_('LINE_TOKEN') } };
    if (body) o.payload = JSON.stringify(body);
    const r = UrlFetchApp.fetch('https://api.line.me/v2/bot/' + path, o);
    return { code: r.getResponseCode(), body: r.getContentText().split(prop_('WEBHOOK_KEY')).join('***') };
  };
  const put = call('put', 'channel/webhook/endpoint', { endpoint: endpoint });
  console.log('Webhook登録: ' + put.code + (put.code === 200 ? '' : ' ' + put.body));
  const get = call('get', 'channel/webhook/endpoint');
  if (get.code === 200) console.log('Webhookの利用: ' + (JSON.parse(get.body).active ? 'オン' : 'オフ（LINE Developersでオンにしてください）'));
  const test = call('post', 'channel/webhook/test', { endpoint: endpoint });
  console.log('Webhook接続テスト: ' + test.code + ' ' + test.body);
}

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }

// ---------- 入口 ----------
function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (e.parameter.key && e.parameter.key === prop_('WEBHOOK_KEY')) {
      (body.events || []).forEach(ev => {
        try { handleEvent_(ev); } catch (err) {
          console.error(err.stack || err);
          if (ev.replyToken) reply_(ev.replyToken, [text_('うまく読み込めませんでした。少し待ってから、もう一度送ってください。')]);
        }
      });
    } else if (body.type === 'pos') {
      savePos_(body);
    }
  } catch (err) { console.error(err.stack || err); }
  return HtmlService.createHtmlOutput('ok'); // ContentServiceだと302になり、LINEの接続テストが失敗する
}

/** 再生ページが、保存済みの再生位置を読むための窓口 */
function doGet(e) {
  const q = e.parameter || {};
  const st = known_(q.u) && validId_(q.b) ? loadPos_(q.u, q.b) : null;
  return ContentService.createTextOutput(JSON.stringify(st || { at: 0, t: 0, m: {} })).setMimeType(ContentService.MimeType.JSON);
}

// ---------- LINEの会話 ----------
function handleEvent_(ev) {
  if (!ev.replyToken || !ev.source || !ev.source.userId) return;
  const uid = userKey_(ev.source.userId);
  if (ev.type === 'follow') return reply_(ev.replyToken, [text_('「書籍」と送ると、聴ける本の一覧が届きます。')]);
  if (ev.type === 'postback') {
    const m = /^talk:([a-z0-9-]+):(\d+)$/.exec(ev.postback.data);
    if (m) reply_(ev.replyToken, talkAudio_(m[1], Number(m[2])));
    return;
  }
  if (ev.type !== 'message') return;
  if (ev.message.type !== 'text') return reply_(ev.replyToken, [text_('「書籍」と送ると、一覧が届きます。')]);

  const input = ev.message.text.trim();
  const books = fetchJson_('books.json');
  if (LIST_WORDS.indexOf(input) >= 0) return reply_(ev.replyToken, [listMessage_(books, '聴きたい本を選んでください')]);

  const hits = search_(books, input);
  if (hits.length === 1) return reply_(ev.replyToken, [bookMessage_(hits[0].id, uid)]);
  if (hits.length > 1) return reply_(ev.replyToken, [listMessage_(hits, hits.length + '冊見つかりました')]);
  reply_(ev.replyToken, [text_('「' + input.slice(0, 50) + '」は見つかりませんでした。「書籍」と送ると一覧が届きます。')]);
}

function norm_(s) {
  return String(s).normalize('NFKC').toLowerCase()
    .replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60)) // カタカナ→ひらがな
    .replace(/[\s『』「」（）()・、。!?:：\-_]/g, '');
}

/** 番号、完全一致、部分一致の順に探す */
function search_(books, input) {
  if (/^[0-9０-９]+$/.test(input)) {
    const b = books[Number(input.normalize('NFKC')) - 1];
    if (b) return [b];
  }
  const q = norm_(input);
  if (!q) return [];
  const keys = b => [b.title].concat(b.aliases || []).map(norm_);
  const exact = books.filter(b => keys(b).indexOf(q) >= 0);
  return exact.length ? exact : books.filter(b => keys(b).some(k => k.indexOf(q) >= 0));
}

// ---------- 返信の見た目 ----------
function text_(t) { return { type: 'text', text: t, quickReply: quick_() }; }
function quick_(extra) {
  const items = (extra || []).concat([{ type: 'action', action: { type: 'message', label: '書籍一覧', text: '書籍' } }]);
  return { items: items };
}
function txt_(t, o) { return Object.assign({ type: 'text', text: String(t), wrap: true }, o || {}); }
function chunk_(a, n) { const r = []; for (let i = 0; i < a.length; i += n) r.push(a.slice(i, i + n)); return r; }
function flex_(alt, bubbles, quick) {
  return { type: 'flex', altText: alt.slice(0, 400), contents: bubbles.length === 1 ? bubbles[0] : { type: 'carousel', contents: bubbles.slice(0, 10) }, quickReply: quick || quick_() };
}
function header_(t, sub) {
  return { type: 'box', layout: 'vertical', backgroundColor: COLOR, paddingAll: '16px',
    contents: [txt_(t, { color: '#FFFFFF', weight: 'bold', size: 'lg' })].concat(sub ? [txt_(sub, { color: '#FFFFFF', size: 'sm' })] : []) };
}

function listMessage_(books, heading) {
  if (!books.length) return text_('まだ書籍が登録されていません。');
  const bubbles = chunk_(books, 8).map(part => ({
    type: 'bubble', header: header_('書籍一覧', heading),
    body: { type: 'box', layout: 'vertical', spacing: 'sm', contents: part.map(b => ({
      type: 'box', layout: 'vertical', paddingAll: '12px', cornerRadius: '8px', backgroundColor: '#FDEFEA',
      action: { type: 'message', label: '選ぶ', text: b.title.slice(0, 300) },
      contents: [txt_(b.title, { weight: 'bold', color: '#231513' }), txt_('約' + b.minutes + '分・全' + b.chapters + '章', { size: 'sm', color: '#6D5550' })]
    })) }
  }));
  return flex_('書籍一覧：' + books.map(b => b.title).join('、'), bubbles);
}

function bookMessage_(id, uid) {
  const b = fetchJson_('books/' + id + '/book.json');
  const st = loadPos_(uid, id) || { t: 0, m: {} };
  const link = extra => playerUrl_(id, uid, extra);
  const buttons = [];
  if (st.t > 3) {
    const i = chapterAt_(b, st.t);
    buttons.push({ type: 'button', style: 'primary', color: COLOR, height: 'sm', action: { type: 'uri', label: '続きから聴く', uri: link('') } });
    buttons.push(txt_((i + 1) + '. ' + b.chapters[i].title + ' の ' + clock_(st.t - b.chapters[i].start) + ' から', { size: 'sm', align: 'center', color: '#6D5550' }));
  }
  buttons.push({ type: 'button', style: st.t > 3 ? 'secondary' : 'primary', color: st.t > 3 ? undefined : COLOR, height: 'sm', action: { type: 'uri', label: '最初から聴く', uri: link('&top=1') } });

  const rows = b.chapters.map((c, i) => {
    const m = (st.m || {})[i];
    const state = m < 0 ? '・聴き終わり' : m > 0 ? '・' + clock_(m - c.start) + ' まで再生済み' : '';
    return { type: 'box', layout: 'horizontal', spacing: 'sm', alignItems: 'center', contents: [
      { type: 'box', layout: 'vertical', flex: 5, paddingAll: '10px', cornerRadius: '8px', backgroundColor: '#FDEFEA',
        action: { type: 'uri', label: '再生', uri: link('&c=' + (i + 1)) },
        contents: [txt_('▶ ' + (i + 1) + '. ' + c.title, { weight: 'bold', color: '#231513' }), txt_(clock_(c.end - c.start) + state, { size: 'xs', color: '#6D5550' })] },
      { type: 'box', layout: 'vertical', flex: 2, paddingAll: '10px',
        action: { type: 'postback', label: 'トーク', data: 'talk:' + id + ':' + (i + 1), displayText: (i + 1) + '. ' + c.title + ' をトークで聴く' },
        contents: [txt_('トークで', { size: 'xs', align: 'center', color: COLOR })] }
    ] };
  });
  const bubbles = chunk_(rows, 10).map((part, n) => ({
    type: 'bubble', header: header_(b.title, '約' + Math.round(b.duration / 60) + '分・全' + b.chapters.length + '章'),
    body: { type: 'box', layout: 'vertical', spacing: 'sm', contents: (n ? [] : buttons.concat([{ type: 'separator', margin: 'md' }])).concat(part) }
  }));
  return flex_(b.title + ' の章一覧', bubbles);
}

function talkAudio_(id, n) {
  const b = fetchJson_('books/' + id + '/book.json');
  const c = b.chapters[n - 1];
  if (!c) return [text_('その章は見つかりませんでした。')];
  const next = b.chapters[n];
  const extra = next ? [{ type: 'action', action: { type: 'postback', label: ('次：' + next.title).slice(0, 20), data: 'talk:' + id + ':' + (n + 1), displayText: (n + 1) + '. ' + next.title + ' をトークで聴く' } }] : [];
  return [{ type: 'audio', originalContentUrl: base_() + 'books/' + id + '/' + encodeURIComponent(c.file), duration: c.ms, quickReply: quick_(extra) }];
}

function chapterAt_(b, t) { let i = 0; b.chapters.forEach((c, j) => { if (t >= c.start - 0.05) i = j; }); return i; }
function clock_(s) { s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

/** openExternalBrowser=1 で、SafariやChromeで開く */
function playerUrl_(id, uid, extra) {
  const m = /\/s\/([\w-]+)\/exec/.exec(prop_('WEBAPP_URL'));
  return base_() + '?openExternalBrowser=1#b=' + id + extra + (m ? '&api=' + m[1] + '&u=' + uid : '');
}

// ---------- 再生位置 ----------
/** LINEのユーザーIDそのものは外に出さず、推測できない別の文字列にする */
function userKey_(userId) {
  const uid = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(userId, prop_('USER_SECRET'))).replace(/=+$/, '');
  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty('u:' + uid)) p.setProperty('u:' + uid, '1');
  return uid;
}
function known_(u) { return /^[\w-]{20,64}$/.test(u || '') && !!prop_('u:' + u); }
function validId_(b) { return /^[a-z0-9-]{1,60}$/.test(b || ''); }
function loadPos_(u, b) { const s = prop_('p:' + u + ':' + b); return s ? JSON.parse(s) : null; }
function savePos_(d) {
  if (!known_(d.u) || !validId_(d.b)) return;
  const num = x => (typeof x === 'number' && isFinite(x) ? Math.round(x * 10) / 10 : 0);
  const m = {};
  Object.keys(d.m || {}).slice(0, 100).forEach(k => { if (/^\d{1,3}$/.test(k)) m[k] = num(d.m[k]); });
  const st = { at: Math.min(num(d.at), Date.now() + 60000), t: num(d.t), m: m };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const old = loadPos_(d.u, d.b);
    if (!old || st.at > old.at) PropertiesService.getScriptProperties().setProperty('p:' + d.u + ':' + d.b, JSON.stringify(st));
  } finally { lock.releaseLock(); }
}

// ---------- 通信 ----------
function base_() { return prop_('PAGES_URL').replace(/\/*$/, '/'); }
function fetchJson_(path) {
  const cache = CacheService.getScriptCache(), hit = cache.get(path);
  if (hit) return JSON.parse(hit);
  const r = UrlFetchApp.fetch(base_() + path, { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error(path + ' を取得できません: ' + r.getResponseCode());
  const d = JSON.parse(r.getContentText('UTF-8'));
  if (d.chapters && d.chapters.forEach) d.chapters.forEach(c => { delete c.text; delete c.points; }); // キャッシュを軽くする
  cache.put(path, JSON.stringify(d), 300);
  return d;
}
function reply_(token, messages) {
  const r = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + prop_('LINE_TOKEN') },
    payload: JSON.stringify({ replyToken: token, messages: messages })
  });
  if (r.getResponseCode() !== 200) console.error('LINE返信エラー ' + r.getResponseCode() + ': ' + r.getContentText());
}
