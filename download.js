const fs = require('fs');
const path = require('path');
const readline = require('readline');
const youtubedl = require('youtube-dl-exec');
const ffmpegPath = require('ffmpeg-static');

const musicDir = path.join(__dirname, 'music');
const songsFile = path.join(__dirname, 'songs.txt');
const failedFile = path.join(__dirname, 'failed.txt');

const MAX_ATTEMPTS = 4;
const RETRY_DELAY_MS = 4000;
const DELAY_BETWEEN_SONGS_MS = 2000;

// YouTube player clients used per attempt. The default client works when
// yt-dlp can use Node as JavaScript runtime (see jsRuntimes below).
const PLAYER_CLIENTS = [
    null,
    null,
    null,
    null
];

if (!fs.existsSync(musicDir)) {
    fs.mkdirSync(musicDir, { recursive: true });
    console.log('Created /music directory.');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const extractVideoId = (url) => {
    try {
        const parsed = new URL(url);
        if (parsed.hostname.includes('youtu.be')) {
            return parsed.pathname.slice(1).split('/')[0] || null;
        }
        return parsed.searchParams.get('v');
    } catch {
        return null;
    }
};

const hasDownloadedMp3 = (videoId) => {
    if (!videoId) return true;
    const files = fs.readdirSync(musicDir);
    return files.some((file) => file.endsWith('.mp3') && file.includes(`[${videoId}]`));
};

const downloadSongOnce = (url, attempt) => {
    return new Promise((resolve) => {
        const clientArg = PLAYER_CLIENTS[(attempt - 1) % PLAYER_CLIENTS.length];
        console.log(`Starting: ${url}${clientArg ? ` (fallback: ${clientArg})` : ''}`);

        const options = {
            extractAudio: true,
            audioFormat: 'mp3',
            audioQuality: 0,
            format: 'bestaudio/best',
            jsRuntimes: 'node',
            embedThumbnail: true,
            embedMetadata: true,
            ffmpegLocation: ffmpegPath,
            output: path.join(musicDir, '%(title)s [%(id)s].%(ext)s'),
            windowsFilenames: true,
            noPlaylist: true,
            forceOverwrites: true,
            retries: 5,
            fragmentRetries: 5
        };

        if (attempt > 1) {
            options.rmCacheDir = true;
        }
        if (clientArg) {
            options.extractorArgs = clientArg;
        }

        const ytDlpProcess = youtubedl.exec(url, options, { reject: false });

        let stderrText = '';
        let showedProgress = false;

        if (ytDlpProcess.stderr) {
            ytDlpProcess.stderr.on('data', (data) => {
                stderrText += data.toString();
            });
        }

        if (ytDlpProcess.stdout) {
            ytDlpProcess.stdout.on('data', (data) => {
                const lines = data.toString().split(/\r?\n/);
                for (const line of lines) {
                    const cleanText = line.trim();
                    if (!cleanText) continue;

                    if (cleanText.includes('[download]') && cleanText.includes('%')) {
                        showedProgress = true;
                        process.stdout.write(`\r\x1b[KProcessing: ${cleanText}`);
                    } else if (cleanText.includes('has already been downloaded')) {
                        if (showedProgress) process.stdout.write('\n');
                        showedProgress = false;
                        console.log(`Info: ${cleanText}`);
                    }
                }
            });
        }

        ytDlpProcess.on('close', (code) => {
            if (showedProgress) {
                process.stdout.write('\n');
            }

            const videoId = extractVideoId(url);
            const fileExists = hasDownloadedMp3(videoId);

            if (code === 0 && fileExists) {
                console.log(`Completed: ${url}\n`);
                resolve(true);
            } else {
                console.error(`Error: Process exited with code ${code}${!fileExists ? ' (MP3 file not found)' : ''}`);
                if (stderrText.trim()) {
                    console.error(stderrText.trim());
                }
                console.error('');
                resolve(false);
            }
        });

        ytDlpProcess.on('error', (err) => {
            if (showedProgress) {
                process.stdout.write('\n');
            }
            console.error(`Failed to start subprocess: ${err.message}\n`);
            resolve(false);
        });
    });
};

const downloadSong = async (url) => {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        if (attempt > 1) {
            const delay = RETRY_DELAY_MS * (attempt - 1);
            console.log(`Retrying (${attempt}/${MAX_ATTEMPTS}) in ${delay / 1000}s: ${url}`);
            await sleep(delay);
        }

        if (await downloadSongOnce(url, attempt)) {
            return true;
        }
    }

    console.error(`Failed after ${MAX_ATTEMPTS} attempts: ${url}\n`);
    return false;
};

const main = async () => {
    if (!fs.existsSync(songsFile)) {
        console.error('Error: songs.txt not found. Please create it and add YouTube URLs.');
        return;
    }

    const fileStream = fs.createReadStream(songsFile);
    const rl = readline.createInterface({
        input: fileStream,
        crlfDelay: Infinity
    });

    const urls = [];
    for await (const line of rl) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#')) {
            urls.push(trimmed);
        }
    }

    console.log(`Found ${urls.length} URLs in songs.txt. Starting yt-dlp downloads...\n`);

    const failedUrls = [];

    for (let i = 0; i < urls.length; i++) {
        const ok = await downloadSong(urls[i]);
        if (!ok) {
            failedUrls.push(urls[i]);
        }
        if (i < urls.length - 1) {
            await sleep(DELAY_BETWEEN_SONGS_MS);
        }
    }

    const succeeded = urls.length - failedUrls.length;
    console.log(`Finished! Downloaded ${succeeded}/${urls.length} songs into /music.`);

    if (failedUrls.length > 0) {
        fs.writeFileSync(failedFile, failedUrls.join('\n') + '\n', 'utf8');
        console.error(`Failed URLs (${failedUrls.length}) saved to failed.txt:`);
        failedUrls.forEach((u) => console.error(` - ${u}`));
    } else if (fs.existsSync(failedFile)) {
        fs.unlinkSync(failedFile);
    }
};

main();
