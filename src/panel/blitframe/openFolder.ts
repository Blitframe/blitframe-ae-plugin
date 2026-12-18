import { ApiError } from '../../core/blitframe/api';
import { errorMessage } from '../hooks';

export interface OpenFolder {
  id: string | null;
  name: string;
}

export const OTHER: OpenFolder = { id: null, name: 'Other Compositions' };

export const foldersRefused = (err: unknown) => err instanceof ApiError && (err.status === 403 || err.status === 404);

export const folderError = (err: unknown, name: string) =>
  err instanceof ApiError && err.code === 'folder_exists' ? 'A project named "' + name + '" already exists.' : errorMessage(err);
