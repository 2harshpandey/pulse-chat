import { setCachedMediaBlob, removeCachedMediaBlob, getCachedMediaForUser, clearOtherSessions } from '../mediaCache';
import { buildDownloadProxyUrl, getSessionToken, getStoredValue, markBlobUrlRevoked, resolveApiBaseUrl } from './utils';

// We use sessionStorage to maintain a unique session ID.
// When the tab is closed, this session ID is lost.
let currentSessionId = '';
if (typeof window !== 'undefined') {
  try {
    currentSessionId = getStoredValue('pulse_session_id') || '';
    if (!currentSessionId) {
      if (window.crypto && window.crypto.randomUUID) {
        currentSessionId = window.crypto.randomUUID();
      } else if (window.crypto && window.crypto.getRandomValues) {
        const array = new Uint32Array(4);
        window.crypto.getRandomValues(array);
        currentSessionId = Array.from(array, dec => dec.toString(36)).join('');
      } else {
        currentSessionId = Date.now().toString(36) + 'fallback';
      }
      try {
        if (typeof sessionStorage !== 'undefined' && sessionStorage) {
          sessionStorage.setItem('pulse_session_id', currentSessionId);
        }
      } catch (_) {}
    }
  } catch (_) {
    currentSessionId = 'pulse_session_' + Date.now();
  }
}

export type TransferType = 'upload' | 'download';
export type TransferState = 'pending' | 'uploading' | 'downloading' | 'paused' | 'success' | 'error';

export interface TransferInfo {
  id: string; // usually messageId
  type: TransferType;
  state: TransferState;
  progress: number;
  error?: string;
  file?: File;
  url?: string;
  abortController?: AbortController;
  chunks?: BlobPart[];
  receivedBytes?: number;
  totalBytes?: number;
  messageObj?: any;
}

const MAX_CONCURRENT_UPLOADS = 2;

class TransferManager {
  private transfers: Map<string, TransferInfo> = new Map();
  private listeners: Set<(transfers: Map<string, TransferInfo>) => void> = new Set();
  // Tracks how many uploads are currently in-flight (HTTP). Used by Chat.tsx
  // to prevent proactive WebSocket reconnect during active uploads.
  public activeUploadCount = 0;
  private runningSlotCount = 0;
  private uploadWaitQueue: Array<() => void> = [];
  private restoredObjectUrls: Map<string, string> = new Map();

  private acquireUploadSlot(abortSignal: AbortSignal): Promise<void> {
    if (this.runningSlotCount < MAX_CONCURRENT_UPLOADS) {
      this.runningSlotCount++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      if (abortSignal.aborted) {
        return reject(new Error('Aborted'));
      }
      const onReady = () => {
        abortSignal.removeEventListener('abort', onAbort);
        this.runningSlotCount++;
        resolve();
      };
      const onAbort = () => {
        const idx = this.uploadWaitQueue.indexOf(onReady);
        if (idx !== -1) this.uploadWaitQueue.splice(idx, 1);
        reject(new Error('Aborted'));
      };
      abortSignal.addEventListener('abort', onAbort, { once: true });
      this.uploadWaitQueue.push(onReady);
    });
  }

  private releaseUploadSlot() {
    this.runningSlotCount = Math.max(0, this.runningSlotCount - 1);
    const next = this.uploadWaitQueue.shift();
    if (next) next();
  }

  subscribe(listener: (transfers: Map<string, TransferInfo>) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    // Create a new Map so React state detects the change
    const newMap = new Map(this.transfers);
    this.listeners.forEach(listener => listener(newMap));
  }

  getTransfer(id: string): TransferInfo | undefined {
    return this.transfers.get(id);
  }

  getAllTransfers(): Map<string, TransferInfo> {
    return this.transfers;
  }

  // --- UPLOAD LOGIC ---
  async startUpload(
    messageId: string,
    file: File,
    roomId: string,
    apiBase: string,
    userId: string,
    messageObj?: any,
    options?: { isPreUpload?: boolean }
  ): Promise<any> {
    if (!file || file.size <= 0) {
      const emptyErr = new Error('Cannot upload an empty (0-byte) file.');
      this.handleUploadError(messageId, emptyErr.message);
      throw emptyErr;
    }

    const isPreUpload = Boolean(options?.isPreUpload);

    // Save to IndexedDB only for committed sends (never pollute IndexedDB for un-sent preview staging)
    if (!isPreUpload) {
      const persistedMetadata = { ...(messageObj || {}), roomId };
      await setCachedMediaBlob(currentSessionId, messageId, 'upload', file, persistedMetadata);
    }

    let startProgress = 0;
    let uploadedBytes = 0;

    // Check status for resumable uploads (skip extra round-trip for fresh background pre-uploads)
    if (!isPreUpload) {
      try {
        const sessionToken = getSessionToken(roomId);
        const statusHeaders: Record<string, string> = {};
        if (sessionToken) statusHeaders['x-session-token'] = sessionToken;
        if (roomId) statusHeaders['x-room-id'] = roomId;
        if (userId) statusHeaders['x-user-id'] = userId;

        const statusUrl = `${apiBase}/api/upload/status?uploadId=${encodeURIComponent(messageId)}&roomId=${encodeURIComponent(roomId)}&userId=${encodeURIComponent(userId)}`;
        const statusRes = await fetch(statusUrl, {
          headers: statusHeaders,
        });
        if (statusRes.ok) {
          const statusData = await statusRes.json();
          uploadedBytes = statusData.uploadedBytes || 0;
          startProgress = (uploadedBytes / file.size) * 0.9;
        }
      } catch (e) {
        // Ignore status check errors, will start from 0
      }
    }

    const abortController = new AbortController();
    const info: TransferInfo = {
      id: messageId,
      type: 'upload',
      state: 'uploading',
      progress: startProgress || 0,
      file,
      abortController,
      messageObj,
    };
    this.transfers.set(messageId, info);
    this.notify();

    const CHUNK_SIZE = 1024 * 1024; // 1MB chunks
    const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
    
    let startChunkIndex = Math.floor(uploadedBytes / CHUNK_SIZE);
    if (startChunkIndex >= totalChunks) startChunkIndex = 0;

    this.activeUploadCount++;
    return new Promise(async (resolve, reject) => {
      let slotAcquired = false;
      try {
        await this.acquireUploadSlot(abortController.signal);
        slotAcquired = true;

        let lastResponseData = null;
        for (let i = startChunkIndex; i < totalChunks; i++) {
          if (abortController.signal.aborted) {
            const currentInfo = this.transfers.get(messageId);
            if (currentInfo) {
              this.transfers.set(messageId, { ...currentInfo, state: 'paused' });
              this.notify();
            }
            this.activeUploadCount = Math.max(0, this.activeUploadCount - 1);
            return reject(new Error('Aborted'));
          }

          const chunk = file.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
          const formData = new FormData();
          formData.append('chunk', chunk);
          formData.append('uploadId', messageId);
          formData.append('chunkIndex', i.toString());
          formData.append('chunkStart', (i * CHUNK_SIZE).toString());
          formData.append('totalChunks', totalChunks.toString());
          formData.append('originalname', file.name);
          formData.append('mimetype', file.type);
          formData.append('userId', userId);
          formData.append('roomId', roomId);
          formData.append('text', messageObj?.text || '');
          if (isPreUpload) {
            formData.append('isPreUpload', 'true');
          }
          const sessionToken = getSessionToken(roomId);
          if (sessionToken) {
            formData.append('sessionToken', sessionToken);
          }
          if (messageObj?.duration !== undefined) {
            formData.append('duration', messageObj.duration.toString());
          }
          if (messageObj?.waveform) {
            formData.append('waveform', JSON.stringify(messageObj.waveform));
          }

          // Retry each chunk up to 3 times on transient network errors.
          // This handles brief mobile signal dips without failing the whole upload.
          const MAX_CHUNK_RETRIES = 3;
          let lastChunkError: any = null;
          let chunkSuccess = false;
          for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES; attempt++) {
            if (abortController.signal.aborted) break;
            try {
              if (attempt > 0) {
                // Exponential backoff: 1s, 2s, 4s
                await new Promise(r => setTimeout(r, 1000 * Math.pow(2, attempt - 1)));
              }
              const chunkHeaders: Record<string, string> = {};
              if (roomId) chunkHeaders['x-room-id'] = roomId;
              if (userId) chunkHeaders['x-user-id'] = userId;
              if (sessionToken) {
                chunkHeaders['x-session-token'] = sessionToken;
              }
              const response = await fetch(`${apiBase}/api/upload/chunk`, {
                method: 'POST',
                headers: chunkHeaders,
                body: formData,
                signal: abortController.signal,
              });

              if (!response.ok) {
                const data = await response.json().catch(() => ({}));
                // Retry on transient 429 rate-limits, abort immediately on other permanent 4xx errors
                if (response.status >= 400 && response.status < 500 && response.status !== 429) {
                  const permanentErr: any = new Error(data.error || 'Upload failed');
                  permanentErr.isPermanent = true;
                  throw permanentErr;
                }
                lastChunkError = new Error(data.error || `Server error ${response.status}`);
                continue; // retry on 429 / 5xx
              }

              lastResponseData = await response.json();
              chunkSuccess = true;
              break;
            } catch (fetchErr: any) {
              if (fetchErr.name === 'AbortError' || fetchErr.isPermanent) throw fetchErr; // don't retry aborts or 4xx
              lastChunkError = fetchErr;
              // Network error — retry
            }
          }

          if (!chunkSuccess) {
            throw lastChunkError || new Error('Upload failed after retries');
          }
          
          const currentInfo = this.transfers.get(messageId);
          if (currentInfo && currentInfo.state === 'uploading') {
            const progress = ((i + 1) / totalChunks) * 0.9;
            this.transfers.set(messageId, { ...currentInfo, progress });
            
            // Only notify periodically or on finish to avoid React spam
            if (i === totalChunks - 1 || i % 2 === 0) {
              this.notify();
            }
          }
        }

        // Upload complete
        const finalInfo = this.transfers.get(messageId);
        if (finalInfo) {
          this.transfers.set(messageId, { ...finalInfo, state: 'success', progress: 1 });
          this.transfers.delete(messageId);
          if (this.restoredObjectUrls.has(messageId)) {
            URL.revokeObjectURL(this.restoredObjectUrls.get(messageId)!);
            this.restoredObjectUrls.delete(messageId);
          }
          removeCachedMediaBlob(currentSessionId, messageId, 'upload').catch(() => {});
          this.notify();
        }
        this.activeUploadCount = Math.max(0, this.activeUploadCount - 1);
        resolve(lastResponseData);

      } catch (err: any) {
        this.activeUploadCount = Math.max(0, this.activeUploadCount - 1);
        if (err.name === 'AbortError' || err.message === 'Aborted') {
          const currentInfo = this.transfers.get(messageId);
          if (currentInfo) {
            this.transfers.set(messageId, { ...currentInfo, state: 'paused' });
            this.notify();
          }
          reject(new Error('Aborted'));
        } else {
          this.handleUploadError(messageId, err.message || 'Upload failed');
          reject(err);
        }
      } finally {
        if (slotAcquired) {
          this.releaseUploadSlot();
        }
      }
    });
  }

  promotePreUpload(messageId: string, file: File, roomId: string, messageObj?: any) {
    const info = this.transfers.get(messageId);
    if (info) {
      info.messageObj = messageObj;
    }
    const persistedMetadata = { ...(messageObj || {}), roomId };
    void setCachedMediaBlob(currentSessionId, messageId, 'upload', file, persistedMetadata).catch(() => {});
  }

  async commitPreUpload(
    publicId: string,
    roomId: string,
    apiBase: string,
    userId: string,
    payload: { text?: string; duration?: number; waveform?: number[] } = {}
  ): Promise<any> {
    const sessionToken = getSessionToken(roomId);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (roomId) headers['x-room-id'] = roomId;
    if (userId) headers['x-user-id'] = userId;
    if (sessionToken) headers['x-session-token'] = sessionToken;

    const response = await fetch(`${apiBase}/api/upload/commit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        publicId,
        roomId,
        userId,
        text: payload.text || '',
        ...(payload.duration !== undefined ? { duration: payload.duration } : {}),
        ...(payload.waveform !== undefined ? { waveform: payload.waveform } : {}),
      }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const err: any = new Error(data.error || `Commit failed (${response.status})`);
      err.status = response.status;
      throw err;
    }
    return response.json();
  }

  async discardPreUploads(
    roomId: string,
    apiBase: string,
    userId: string,
    uploadIds: string[],
    publicIds: string[],
    keepalive = false
  ): Promise<void> {
    if ((!uploadIds || uploadIds.length === 0) && (!publicIds || publicIds.length === 0)) return;
    try {
      const sessionToken = getSessionToken(roomId);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (roomId) headers['x-room-id'] = roomId;
      if (userId) headers['x-user-id'] = userId;
      if (sessionToken) headers['x-session-token'] = sessionToken;

      await fetch(`${apiBase}/api/upload/discard`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          uploadIds,
          publicIds,
          roomId,
          userId,
        }),
        keepalive,
      });
    } catch (_) {
      // Best effort cleanup; backend TTL reaper handles offline disconnects
    }
  }

  pauseTransfer(id: string) {
    const info = this.transfers.get(id);
    if (info && info.abortController) {
      info.abortController.abort(); // this triggers onabort which sets state to paused
    }
  }

  resumeUpload(id: string, roomId: string, apiBase: string, userId: string): Promise<any> | null {
    const info = this.transfers.get(id);
    if (!info || info.type !== 'upload' || info.state !== 'paused' || !info.file) return null;
    return this.startUpload(id, info.file, roomId, apiBase, userId, info.messageObj);
  }

  cancelTransfer(id: string) {
    const info = this.transfers.get(id);
    if (info) {
      this.transfers.delete(id);
      if (info.abortController) info.abortController.abort();
      if (this.restoredObjectUrls.has(id)) {
        try {
          URL.revokeObjectURL(this.restoredObjectUrls.get(id)!);
        } catch (_) {}
        this.restoredObjectUrls.delete(id);
      }

      // Cleanup partial/upload from IndexedDB
      removeCachedMediaBlob(currentSessionId, id, info.type === 'upload' ? 'upload' : 'download_partial').catch(() => {});

      this.notify();
    }
  }

  /**
   * Aborts an in-flight/paused upload, revokes its object URL, and purges it from IndexedDB.
   */
  discardUpload(id: string) {
    if (!id) return;
    this.cancelTransfer(id);
    if (this.restoredObjectUrls.has(id)) {
      try {
        URL.revokeObjectURL(this.restoredObjectUrls.get(id)!);
      } catch (_) {}
      this.restoredObjectUrls.delete(id);
    }
    removeCachedMediaBlob(currentSessionId, id, 'upload').catch(() => {});
  }

  private handleUploadError(id: string, errorMsg: string) {
    const currentInfo = this.transfers.get(id);
    if (currentInfo) {
      this.transfers.set(id, { ...currentInfo, state: 'error', error: errorMsg });
      this.notify();
    }
  }

  // --- DOWNLOAD LOGIC ---
  async startDownload(messageId: string, url: string, filename: string): Promise<void> {
    const existing = this.transfers.get(messageId);
    const startByte = existing?.receivedBytes || 0;
    const existingChunks = existing?.chunks || [];
    const abortController = new AbortController();

    const info: TransferInfo = {
      id: messageId,
      type: 'download',
      state: 'downloading',
      progress: existing?.progress || 0,
      url,
      abortController,
      chunks: existingChunks,
      receivedBytes: startByte,
      totalBytes: existing?.totalBytes || 0,
    };
    this.transfers.set(messageId, info);
    this.notify();

    try {
      const headers = new Headers();
      if (startByte > 0) {
        headers.append('Range', `bytes=${startByte}-`);
      }
      
      let response;
      const isCloudinaryRaw = url.startsWith('https://res.cloudinary.com/') && url.includes('/raw/upload/');

      if (!isCloudinaryRaw) {
        try {
          response = await fetch(url, { headers, signal: abortController.signal });
        } catch (err) {
          // network error, let proxy fallback handle it
        }
      }

      if (!response || (!response.ok && response.status !== 206)) {
        const proxyUrl = buildDownloadProxyUrl(url, filename);
        const proxyHeaders = new Headers(headers);
        const roomId = getStoredValue('pulse_room_id') || getStoredValue('pulseRoomId');
        if (roomId) proxyHeaders.set('x-room-id', roomId);
        const sessionToken = getSessionToken(roomId || undefined);
        if (sessionToken) proxyHeaders.set('x-session-token', sessionToken);
        const userId = getStoredValue('pulse_user_id') || getStoredValue('pulseUserId');
        if (userId) proxyHeaders.set('x-user-id', userId);
        response = await fetch(proxyUrl, { headers: proxyHeaders, signal: abortController.signal });
      }

      if (!response.ok && response.status !== 206) throw new Error('Fetch failed');

      let effectiveStartByte = startByte;
      let chunks = existingChunks;
      if (response.status === 200 && effectiveStartByte > 0) {
        effectiveStartByte = 0;
        chunks = [];
      }

      const contentLength = response.headers.get('content-length');
      const total = contentLength ? parseInt(contentLength, 10) + effectiveStartByte : (existing?.totalBytes || 0);
      
      const currentInfo = this.transfers.get(messageId);
      if (currentInfo) {
        currentInfo.totalBytes = total;
        if (effectiveStartByte === 0) currentInfo.receivedBytes = 0;
      }

      if (total > 0 && response.body) {
        const reader = response.body.getReader();
        let received = effectiveStartByte;
        let lastNotifyTime = Date.now();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) chunks.push(value);
          received += (value?.length ?? 0);
          const current = this.transfers.get(messageId);
          if (current && current.state === 'downloading') {
            current.receivedBytes = received;
            current.chunks = chunks;
            this.transfers.set(messageId, { ...current, progress: received / total });
            
            // Throttle UI updates to at most once every 100ms to prevent main thread blocking
            const now = Date.now();
            if (now - lastNotifyTime >= 100) {
              this.notify();
              lastNotifyTime = now;
            }
          }
        }
        // Ensure the final 100% progress is always notified
        this.notify();
      } else {
        const blob = await response.blob();
        chunks.push(blob);
      }

      const blob = new Blob(chunks);
      const objectUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      link.style.display = 'none';
      link.tabIndex = -1;
      const anchorHost =
        document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : document.body;
      anchorHost.appendChild(link);
      link.click();
      anchorHost.removeChild(link);
      setTimeout(() => window.URL.revokeObjectURL(objectUrl), 30_000);

      this.transfers.delete(messageId);
      this.notify();
      
      // Cleanup partial from IndexedDB
      removeCachedMediaBlob(currentSessionId, messageId, 'download_partial').catch(() => {});
    } catch (err: any) {
      if (err.name === 'AbortError') {
        const currentInfo = this.transfers.get(messageId);
        if (currentInfo) {
          this.transfers.set(messageId, { ...currentInfo, state: 'paused' });
          this.notify();
          // Save partial to IndexedDB
          setCachedMediaBlob(currentSessionId, messageId, 'download_partial', new Blob(currentInfo.chunks || []), {
            url, filename, progress: currentInfo.progress, receivedBytes: currentInfo.receivedBytes, totalBytes: currentInfo.totalBytes
          }).catch(() => {});
        }
      } else {
        const currentInfo = this.transfers.get(messageId);
        if (currentInfo) {
          this.transfers.set(messageId, { ...currentInfo, state: 'error', error: err.message });
          this.notify();
        }
      }
    }
  }

  resumeDownload(id: string, filename: string): Promise<void> | null {
    const info = this.transfers.get(id);
    if (!info || info.type !== 'download' || info.state !== 'paused' || !info.url) return null;
    return this.startDownload(id, info.url, filename);
  }

  // Restore session downloads from IndexedDB
  async restoreSessionDownloads(): Promise<void> {
    const records = await getCachedMediaForUser(currentSessionId);
    
    let restored = false;
    for (const record of records) {
      if (record.sourceUrl === 'download_partial' && record.metadata) {
        this.transfers.set(record.messageId, {
          id: record.messageId,
          type: 'download',
          state: 'paused',
          progress: record.metadata.progress || 0,
          url: record.metadata.url,
          chunks: [record.blob],
          receivedBytes: record.metadata.receivedBytes || 0,
          totalBytes: record.metadata.totalBytes || 0,
        });
        restored = true;
      }
    }
    if (restored) this.notify();
  }

  // Restore session uploads from IndexedDB scoped to the active room
  async restoreSessionUploads(roomId?: string): Promise<any[]> {
    await clearOtherSessions(currentSessionId);
    
    const records = await getCachedMediaForUser(currentSessionId);
    const restoredMessages: any[] = [];
    const normalizedTargetRoom = roomId ? roomId.trim().toLowerCase() : null;
    
    for (const record of records) {
      if (record.sourceUrl === 'upload' && record.metadata) {
        const recordRoom = typeof record.metadata.roomId === 'string' ? record.metadata.roomId.trim().toLowerCase() : null;
        if (normalizedTargetRoom && recordRoom && recordRoom !== normalizedTargetRoom) {
          continue;
        }
        if (!this.transfers.has(record.messageId)) {
          const file = new File([record.blob], record.metadata.originalName || 'file', { type: record.blob.type });
          this.transfers.set(record.messageId, {
            id: record.messageId,
            type: 'upload',
            state: 'paused',
            progress: 0,
            file,
            messageObj: record.metadata,
          });
        }
        
        // Return the message object with isUploading = true so Chat.tsx can display it
        const restoredMsg = { ...record.metadata, isUploading: true };
        // Create an object URL for the blob so it renders, revoking any stale prior URL
        if (this.restoredObjectUrls.has(record.messageId)) {
          URL.revokeObjectURL(this.restoredObjectUrls.get(record.messageId)!);
        }
        const objUrl = URL.createObjectURL(record.blob);
        this.restoredObjectUrls.set(record.messageId, objUrl);
        restoredMsg.url = objUrl;
        restoredMessages.push(restoredMsg);
      }
    }
    
    if (restoredMessages.length > 0) {
      this.notify();
    }
    return restoredMessages;
  }
}

export const transferManager = new TransferManager();

/**
 * Shared cleanup for discarded/deleted unsent or failed uploads across selection and overlay controls.
 */
export function cleanupDiscardedUploads(
  messageIds: string[],
  messages: Array<{ id?: string; clientTempId?: string; preUploadId?: string; url?: string; localBlobUrl?: string; isUploading?: boolean; uploadError?: boolean }>,
  options: { roomId: string; userId: string; apiBase?: string }
): string[] {
  const { roomId, userId, apiBase = resolveApiBaseUrl() } = options;
  const uploadIdsToDiscard: string[] = [];

  for (const id of messageIds) {
    if (!id) continue;
    const msg = messages.find((m) => m.id === id || m.clientTempId === id);
    const transfer = transferManager.getTransfer(id);
    const isUpload = Boolean(msg?.isUploading || msg?.uploadError || transfer?.type === 'upload');
    if (!isUpload) continue;

    uploadIdsToDiscard.push(id);
    transferManager.discardUpload(id);

    for (const aliasId of [msg?.clientTempId, msg?.preUploadId]) {
      if (aliasId && aliasId !== id) {
        uploadIdsToDiscard.push(aliasId);
        transferManager.discardUpload(aliasId);
      }
    }

    for (const candidateUrl of [msg?.url, msg?.localBlobUrl]) {
      if (candidateUrl && candidateUrl.startsWith('blob:')) {
        markBlobUrlRevoked(candidateUrl);
        try {
          URL.revokeObjectURL(candidateUrl);
        } catch (_) {}
      }
    }
  }

  if (uploadIdsToDiscard.length > 0 && roomId && userId) {
    void transferManager.discardPreUploads(roomId, apiBase, userId, uploadIdsToDiscard, [], false);
  }

  return uploadIdsToDiscard;
}
