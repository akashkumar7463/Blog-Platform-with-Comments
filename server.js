import http from 'node:http';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';

const root = dirname(fileURLToPath(import.meta.url));
const publicDir = join(root, 'public');
const mongoClient = new MongoClient(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017');
const database = mongoClient.db(process.env.MONGODB_DB || 'inkwell');
const users = database.collection('users');
const posts = database.collection('posts');
const comments = database.collection('comments');
const sessions = database.collection('sessions');

const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
const cleanUser = user => user && ({ id: user.id, name: user.name, email: user.email });
const hashPassword = password => { const salt = randomBytes(16).toString('hex'); return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`; };
const verifyPassword = (password, stored) => { const [salt, key] = stored.split(':'); const derived = scryptSync(password, salt, 64); return timingSafeEqual(derived, Buffer.from(key, 'hex')); };
const parseCookies = req => Object.fromEntries((req.headers.cookie || '').split(';').filter(Boolean).map(item => { const [key, ...value] = item.trim().split('='); return [key, decodeURIComponent(value.join('='))]; }));
const currentUser = async req => { const session = await sessions.findOne({ id: parseCookies(req).session }); return session ? users.findOne({ id: session.userId }) : null; };
const body = req => new Promise((resolve, reject) => { let data = ''; req.on('data', chunk => data += chunk); req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); } }); });
const requireUser = async (req, res) => { const user = await currentUser(req); if (!user) json(res, 401, { error: 'Please log in to continue.' }); return user; };
const loadAuthors = async postsToLoad => { const ids = [...new Set(postsToLoad.flatMap(post => [post.userId, ...post.commentUserIds]))]; const authorList = await users.find({ id: { $in: ids } }).toArray(); return new Map(authorList.map(user => [user.id, user])); };
const decoratePost = async post => { const postComments = await comments.find({ postId: post.id }).sort({ createdAt: 1 }).toArray(); const authors = await loadAuthors([{ ...post, commentUserIds: postComments.map(comment => comment.userId) }]); return { ...post, author: cleanUser(authors.get(post.userId)), comments: postComments.map(comment => ({ ...comment, author: cleanUser(authors.get(comment.userId)) })) }; };

async function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`); const path = url.pathname;
  try {
    if (req.method === 'GET' && path === '/api/me') return json(res, 200, { user: cleanUser(await currentUser(req)) });
    if (req.method === 'GET' && path === '/api/posts') { const allPosts = await posts.find().sort({ createdAt: -1 }).toArray(); return json(res, 200, { posts: await Promise.all(allPosts.map(decoratePost)) }); }
    if (req.method === 'POST' && path === '/api/register') {
      const { name, email, password } = await body(req); const normalizedEmail = email?.toLowerCase().trim();
      if (!name?.trim() || !normalizedEmail || !password || password.length < 6) return json(res, 400, { error: 'Name, email, and a 6+ character password are required.' });
      if (await users.findOne({ email: normalizedEmail })) return json(res, 409, { error: 'An account with that email already exists.' });
      const user = { id: randomUUID(), name: name.trim(), email: normalizedEmail, password: hashPassword(password), createdAt: new Date().toISOString() }; await users.insertOne(user);
      const session = { id: randomBytes(24).toString('hex'), userId: user.id }; await sessions.insertOne(session); res.setHeader('Set-Cookie', `session=${session.id}; HttpOnly; Path=/; SameSite=Lax`); return json(res, 201, { user: cleanUser(user) });
    }
    if (req.method === 'POST' && path === '/api/login') {
      const { email, password } = await body(req); const user = await users.findOne({ email: email?.toLowerCase().trim() });
      if (!user || !verifyPassword(password || '', user.password)) return json(res, 401, { error: 'Email or password is incorrect.' });
      await sessions.deleteMany({ userId: user.id }); const session = { id: randomBytes(24).toString('hex'), userId: user.id }; await sessions.insertOne(session); res.setHeader('Set-Cookie', `session=${session.id}; HttpOnly; Path=/; SameSite=Lax`); return json(res, 200, { user: cleanUser(user) });
    }
    if (req.method === 'POST' && path === '/api/logout') { const user = await currentUser(req); if (user) await sessions.deleteMany({ userId: user.id }); res.setHeader('Set-Cookie', 'session=; HttpOnly; Max-Age=0; Path=/'); return json(res, 200, { ok: true }); }
    if (req.method === 'POST' && path === '/api/posts') {
      const user = await requireUser(req, res); if (!user) return; const { title, excerpt, content, category } = await body(req); if (!title?.trim() || !content?.trim()) return json(res, 400, { error: 'Title and content are required.' });
      const post = { id: randomUUID(), userId: user.id, title: title.trim(), excerpt: excerpt?.trim() || content.trim().slice(0, 140), content: content.trim(), category: category?.trim() || 'Ideas', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; await posts.insertOne(post); return json(res, 201, { post: await decoratePost(post) });
    }
    const postMatch = path.match(/^\/api\/posts\/([^/]+)$/); const commentMatch = path.match(/^\/api\/posts\/([^/]+)\/comments$/);
    if (postMatch && ['PUT', 'DELETE'].includes(req.method)) {
      const user = await requireUser(req, res); if (!user) return; const post = await posts.findOne({ id: postMatch[1] }); if (!post) return json(res, 404, { error: 'Post not found.' }); if (post.userId !== user.id) return json(res, 403, { error: 'You can only change your own posts.' });
      if (req.method === 'DELETE') { await posts.deleteOne({ id: post.id }); await comments.deleteMany({ postId: post.id }); return json(res, 200, { ok: true }); }
      const values = await body(req); const update = { title: values.title?.trim() || post.title, excerpt: values.excerpt?.trim() || post.excerpt, content: values.content?.trim() || post.content, category: values.category?.trim() || post.category, updatedAt: new Date().toISOString() }; await posts.updateOne({ id: post.id }, { $set: update }); return json(res, 200, { post: await decoratePost({ ...post, ...update }) });
    }
    if (commentMatch && req.method === 'POST') { const user = await requireUser(req, res); if (!user) return; if (!await posts.findOne({ id: commentMatch[1] })) return json(res, 404, { error: 'Post not found.' }); const { text } = await body(req); if (!text?.trim()) return json(res, 400, { error: 'Comment cannot be empty.' }); const comment = { id: randomUUID(), postId: commentMatch[1], userId: user.id, text: text.trim(), createdAt: new Date().toISOString() }; await comments.insertOne(comment); return json(res, 201, { comment: { ...comment, author: cleanUser(user) } }); }
    if (req.method === 'GET') { const filePath = path === '/' ? join(publicDir, 'index.html') : join(publicDir, path); if (existsSync(filePath)) { const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' }; res.writeHead(200, { 'Content-Type': types[filePath.slice(filePath.lastIndexOf('.'))] || 'application/octet-stream' }); return res.end(readFileSync(filePath)); } }
    json(res, 404, { error: 'Not found.' });
  } catch (error) { json(res, 500, { error: error.message || 'Server error.' }); }
}

await mongoClient.connect();
await Promise.all([users.createIndex({ email: 1 }, { unique: true }), posts.createIndex({ createdAt: -1 }), comments.createIndex({ postId: 1 }), sessions.createIndex({ id: 1 }, { unique: true })]);
http.createServer(route).listen(3000, () => console.log('Inkwell running at http://localhost:3000'));
