import { Body, Controller, Get, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiCreatedResponse, ApiProperty } from '@nestjs/swagger';
import { Response } from 'express';
import * as fs from 'fs';
import { JwtGuard } from '../auth/jwt.guard';
import { FileShareService } from './file-share.service';

// Keep share creation authenticated even when development disables the app JwtGuard.
class ShareCreationGuard extends JwtGuard {}

export class CreateFileShare {
    @ApiProperty() file: string;
    @ApiProperty({ required: false, default: 86400, minimum: 1, maximum: 604800 }) expiresIn?: number;
}
export class FileShare {
    @ApiProperty() url: string;
    @ApiProperty() expiresAt: string;
}

@Controller('api/file-shares')
export class FileShareController {
    constructor(private readonly shares: FileShareService) {}

    @Post()
    @UseGuards(ShareCreationGuard)
    @ApiCreatedResponse({ type: FileShare })
    create(@Body() body: CreateFileShare, @Res({ passthrough: true }) response: Response) {
        response.setHeader('Cache-Control', 'no-store');
        return this.shares.create(body?.file, body?.expiresIn);
    }

    @Get('download')
    download(@Query('token') token: string, @Res() response: Response) {
        response.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
        const file = this.shares.redeem(token);
        response.attachment(file.name);
        response.set({ 'Content-Type': 'application/octet-stream', 'Content-Length': String(file.size) });
        const stream = fs.createReadStream('', { fd: file.fd, autoClose: true });
        response.on('close', () => stream.destroy());
        stream.on('error', () => response.destroy());
        stream.pipe(response);
    }
}
