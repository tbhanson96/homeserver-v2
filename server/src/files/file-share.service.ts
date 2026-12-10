import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ConfigService } from '../config/config.service';

export const MAX_SHARE_SECONDS = 7 * 24 * 60 * 60;
export const DEFAULT_SHARE_SECONDS = 24 * 60 * 60;

@Injectable()
export class FileShareService {
    constructor(private readonly config: ConfigService) {}

    private signature(payload: string): Buffer {
        // Domain separation prevents share capabilities from becoming login JWTs.
        const key = createHmac('sha256', this.config.config.auth.jwtSecret)
            .update('homeserver/file-share/v1').digest();
        return createHmac('sha256', key).update(payload).digest();
    }

    private openFile(file: string): number {
        if (typeof file !== 'string' || file.length > 4096 || file.includes('\\') || file.includes('\0')) {
            throw new Error('Invalid path');
        }
        const parts = file.replace(/^\//, '').split('/');
        if (parts.some(p => !p || p === '.' || p === '..')) { throw new Error('Invalid path'); }
        const root = fs.realpathSync(this.config.config.files.homeDir);
        const mounts: Record<string, string> = this.config.config.files.shareMounts || {};
        let base = root;
        const alias = path.join(root, parts[0]);
        const target = mounts[parts[0]];
        if (target && path.isAbsolute(target) && fs.lstatSync(alias).isSymbolicLink()) {
            // Only an administrator-configured top-level storage alias is allowed.
            // Never follow its live target: a swap cannot redirect our open.
            if (path.resolve(root, fs.readlinkSync(alias)) !== path.resolve(target)) {
                throw new Error('Storage alias changed');
            }
            base = path.resolve(target);
            parts.shift();
            if (!parts.length) { throw new Error('Not a file'); }
        }
        // Walk the trusted base from / as well, so target ancestors cannot be
        // swapped for symlinks. Keep every subsequent open anchored to a held fd.
        let directory = fs.openSync('/', fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
        try {
            for (const component of [...base.split('/').filter(Boolean), ...parts.slice(0, -1)]) {
                const next = fs.openSync(`/proc/self/fd/${directory}/${component}`,
                    fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
                fs.closeSync(directory);
                directory = next;
            }
            const fd = fs.openSync(`/proc/self/fd/${directory}/${parts[parts.length - 1]}`,
                fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
            if (!fs.fstatSync(fd).isFile()) { fs.closeSync(fd); throw new Error('Not a file'); }
            return fd;
        } finally { fs.closeSync(directory); }
    }

    private identity(fd: number): string {
        const s = fs.fstatSync(fd, { bigint: true });
        return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
    }

    create(file: string, expiresIn: number = DEFAULT_SHARE_SECONDS) {
        if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > MAX_SHARE_SECONDS) {
            throw new BadRequestException('Expiration must be 1–604800 seconds');
        }
        let fd: number | undefined;
        try {
            const origin = new URL(this.config.config.app.publicOrigin);
            if (origin.protocol !== 'https:' || origin.username || origin.password) { throw new Error('Invalid public origin'); }
            fd = this.openFile(file);
            const expires = Math.floor(Date.now() / 1000) + expiresIn;
            const payload = Buffer.from(JSON.stringify({ v: 1, file, expires, identity: this.identity(fd) })).toString('base64url');
            const token = payload + '.' + this.signature(payload).toString('base64url');
            return {
                url: new URL('/api/file-shares/download?token=' + token, this.config.config.app.publicOrigin).href,
                expiresAt: new Date(expires * 1000).toISOString(),
            };
        } catch {
            throw new BadRequestException('Cannot share this file');
        } finally { if (fd !== undefined) { fs.closeSync(fd); } }
    }

    redeem(token: string) {
        let fd: number | undefined;
        try {
            if (typeof token !== 'string' || token.length > 12000 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) { throw new Error(); }
            const [payload, signature] = token.split('.');
            if (!timingSafeEqual(this.signature(payload), Buffer.from(signature, 'base64url'))) { throw new Error(); }
            const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
            const now = Math.floor(Date.now() / 1000);
            if (data.v !== 1 || !Number.isInteger(data.expires) || data.expires <= now || data.expires > now + MAX_SHARE_SECONDS) { throw new Error(); }
            fd = this.openFile(data.file);
            if (this.identity(fd) !== data.identity) { throw new Error(); }
            return { fd, name: path.basename(data.file), size: fs.fstatSync(fd).size };
        } catch {
            if (fd !== undefined) { fs.closeSync(fd); }
            // Never include the token or filesystem details in an error/log.
            throw new NotFoundException('Share unavailable');
        }
    }
}
