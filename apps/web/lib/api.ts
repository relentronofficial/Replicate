import type {
  AssetDto,
  CreateUploadResponse,
  DownloadResponse,
  GenerationDto,
  MusicChoice,
  MusicTrackDto,
  Problem,
  ProjectDto,
  ProjectSummary,
  UploadKind,
} from '@replicut/schemas';
import { API_BASE } from './config';

export class ApiError extends Error {
  constructor(readonly problem: Partial<Problem> & { status: number }) {
    super(problem.detail ?? problem.title ?? `HTTP ${problem.status}`);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: init.body ? { 'content-type': 'application/json' } : undefined,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as Partial<Problem>;
    throw new ApiError({ ...body, status: res.status });
  }
  return (await res.json()) as T;
}

const post = <T>(path: string, body: unknown = {}) =>
  call<T>(path, { method: 'POST', body: JSON.stringify(body) });

export const api = {
  createUpload: (kind: UploadKind, file: File) =>
    post<CreateUploadResponse>('/uploads', {
      kind,
      filename: file.name,
      bytes: file.size,
      mime: file.type,
      attestation: true,
    }),
  completeUpload: (assetId: string) => post<AssetDto>(`/assets/${assetId}/complete`),
  createProject: (
    referenceAssetId: string,
    sourceAssetId: string,
    instagramHandle?: string,
    music?: MusicChoice,
  ) =>
    post<ProjectDto>('/projects', {
      referenceAssetId,
      sourceAssetId,
      ...(instagramHandle ? { instagramHandle } : {}),
      ...(music ? { music } : {}),
    }),
  updateProject: (projectId: string, music: MusicChoice) =>
    call<ProjectDto>(`/projects/${projectId}`, {
      method: 'PATCH',
      body: JSON.stringify({ music }),
    }),
  listMusic: () => call<MusicTrackDto[]>('/music-tracks'),
  addMusic: (assetId: string, title: string, artist?: string) =>
    post<MusicTrackDto>('/music-tracks', { assetId, title, ...(artist ? { artist } : {}) }),
  createGeneration: (projectId: string) =>
    post<GenerationDto>(`/projects/${projectId}/generations`),
  getGeneration: (id: string) => call<GenerationDto>(`/generations/${id}`),
  download: (id: string) => post<DownloadResponse>(`/generations/${id}/download`),
  listProjects: () => call<ProjectSummary[]>('/projects'),
  eventsUrl: (id: string) => `${API_BASE}/generations/${id}/events`,
};

export type Api = typeof api;
