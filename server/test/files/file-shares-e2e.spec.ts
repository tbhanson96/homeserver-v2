import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import request from 'supertest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHmac } from 'crypto';
import { FileShareController } from '../../src/files/file-share.controller';
import { FileShareService } from '../../src/files/file-share.service';
import { JwtGuard } from '../../src/auth/jwt.guard';
import { ConfigService } from '../../src/config/config.service';

describe('File shares (real filesystem and HTTP)', () => {
    let app: INestApplication;
    let root: string;
    let cookie: string;
    let storage: string;
    const secret = 'test-only-private-key-with-sufficient-entropy';
    const urlPath = (url: string) => new URL(url).pathname + new URL(url).search;
    const signed = (data: any) => {
        const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
        const key = createHmac('sha256', secret).update('homeserver/file-share/v1').digest();
        return payload + '.' + createHmac('sha256', key).update(payload).digest('base64url');
    };
    beforeAll(async () => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-shares-'));
        storage = fs.mkdtempSync(path.join(os.tmpdir(), 'share-storage-'));
        fs.mkdirSync(path.join(storage, 'Documents'));
        fs.symlinkSync(path.join(storage, 'Documents'), path.join(root, 'Documents'));
        fs.writeFileSync(path.join(storage, 'Documents', 'mounted #%.txt'), 'mounted file');
        fs.symlinkSync('/etc', path.join(storage, 'Documents', 'escape'));
        fs.writeFileSync(path.join(root, 'hello #%.txt'), 'harmless share test');
        fs.writeFileSync(path.join(root, 'other.txt'), 'not shared');
        fs.mkdirSync(path.join(root, 'folder'));
        fs.symlinkSync('/etc/passwd', path.join(root, 'symlink'));
        fs.symlinkSync('/etc', path.join(root, 'linked-dir'));
        const module = await Test.createTestingModule({
            imports: [JwtModule.register({ secret })],
            controllers: [FileShareController], providers: [FileShareService, JwtGuard,
                { provide: ConfigService, useValue: { config: {
                    auth: { jwtSecret: secret }, files: { homeDir: root, shareMounts: { Documents: path.join(storage, 'Documents') } },
                    app: { publicOrigin: 'https://files.timbhanson.com' },
                } } }],
        }).compile();
        app = module.createNestApplication();
        await app.init();
        cookie = 'access_token=' + module.get(JwtService).sign({ username: 'test' });
    });
    afterAll(async () => { await app.close(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(storage, { recursive: true, force: true }); });
    const create = (body: any) => request(app.getHttpServer()).post('/api/file-shares').set('Cookie', cookie).send(body);
    it('requires authentication and does not treat share tokens as login tokens', async () => {
        await request(app.getHttpServer()).post('/api/file-shares').send({ file: '/other.txt' }).expect(401);
        const { body } = await create({ file: '/other.txt' }).expect(201);
        await request(app.getHttpServer()).post('/api/file-shares')
            .set('Cookie', 'access_token=' + new URL(body.url).searchParams.get('token')).send({ file: '/other.txt' }).expect(401);
    });
    it('downloads exactly one file anonymously with safe headers and a default 24h expiry', async () => {
        const { body } = await create({ file: '/hello #%.txt' }).expect(201);
        expect(Date.parse(body.expiresAt) - Date.now()).toBeGreaterThan(86398000);
        expect(body.url.startsWith('https://files.timbhanson.com/')).toBe(true);
        const res = await request(app.getHttpServer()).get(urlPath(body.url)).expect(200);
        expect(res.body.toString()).toBe('harmless share test');
        expect(res.headers['content-type']).toBe('application/octet-stream');
        expect(res.headers['content-disposition']).toMatch(/^attachment;/);
        expect(res.headers['cache-control']).toContain('no-store');
        expect(res.headers['referrer-policy']).toBe('no-referrer');
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        await request(app.getHttpServer()).post(urlPath(body.url)).expect(404);
    });
    it('bounds lifetime and rejects malformed requests, directories, traversal and symlinks', async () => {
        for (const expiresIn of [0, -1, 604801, 1.5, '86400', null]) {
            await create({ file: '/other.txt', expiresIn }).expect(400);
        }
        await create({ file: '/other.txt', expiresIn: 604800 }).expect(201);
        for (const file of ['../etc/passwd', '/folder/../../etc/passwd', '/folder', '/symlink', '/linked-dir/passwd', '//etc/passwd', 'other.txt\0', 'folder\\other.txt', null]) {
            await create({ file }).expect(400);
        }
        await create({}).expect(400);
    });
    it('rejects missing, malformed, tampered and expired capabilities', async () => {
        const { body } = await create({ file: '/other.txt', expiresIn: 1 }).expect(201);
        const token = new URL(body.url).searchParams.get('token')!;
        const data = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString());
        const changed = Buffer.from(JSON.stringify({ ...data, file: '/hello #%.txt' })).toString('base64url') + '.' + token.split('.')[1];
        for (const bad of ['', 'invalid', changed, token.slice(0, -2) + 'AA', signed({ ...data, expires: Math.floor(Date.now()/1000) - 1 }), signed({ ...data, file: '../etc/passwd' })]) {
            await request(app.getHttpServer()).get('/api/file-shares/download').query({ token: bad }).expect(404);
        }
        await new Promise(resolve => setTimeout(resolve, 1100));
        await request(app.getHttpServer()).get(urlPath(body.url)).expect(404);
    });
    it('shares only files beneath an explicitly configured storage alias', async () => {
        const { body } = await create({ file: '/Documents/mounted #%.txt' }).expect(201);
        const res = await request(app.getHttpServer()).get(urlPath(body.url)).expect(200);
        expect(res.body.toString()).toBe('mounted file');
        await create({ file: '/Documents' }).expect(400);
        await create({ file: '/Documents/../other.txt' }).expect(400);
        await create({ file: '/Documents/escape/passwd' }).expect(400);
        fs.symlinkSync(path.join(storage, 'Documents'), path.join(root, 'unconfigured'));
        await create({ file: '/unconfigured/mounted #%.txt' }).expect(400);
        // A changed top-level alias must invalidate existing capabilities too.
        fs.unlinkSync(path.join(root, 'Documents'));
        fs.symlinkSync('/etc', path.join(root, 'Documents'));
        await create({ file: '/Documents/passwd' }).expect(400);
        await request(app.getHttpServer()).get(urlPath(body.url)).expect(404);
        fs.unlinkSync(path.join(root, 'Documents'));
        fs.symlinkSync(path.join(storage, 'Documents'), path.join(root, 'Documents'));
    });
    it('rejects symlink swaps in configured storage target ancestors', async () => {
        fs.renameSync(path.join(storage, 'Documents'), path.join(storage, 'original'));
        fs.symlinkSync(path.join(storage, 'original'), path.join(storage, 'Documents'));
        await create({ file: '/Documents/mounted #%.txt' }).expect(400);
        fs.unlinkSync(path.join(storage, 'Documents'));
        fs.renameSync(path.join(storage, 'original'), path.join(storage, 'Documents'));
    });
    it('rejects replacement files and symlink swaps after creation', async () => {
        fs.writeFileSync(path.join(root, 'swap.txt'), 'original');
        const { body } = await create({ file: '/swap.txt' }).expect(201);
        fs.renameSync(path.join(root, 'swap.txt'), path.join(root, 'old.txt'));
        fs.writeFileSync(path.join(root, 'swap.txt'), 'replacement');
        await request(app.getHttpServer()).get(urlPath(body.url)).expect(404);
        fs.unlinkSync(path.join(root, 'swap.txt'));
        fs.symlinkSync(path.join(root, 'old.txt'), path.join(root, 'swap.txt'));
        await request(app.getHttpServer()).get(urlPath(body.url)).expect(404);
    });
});
