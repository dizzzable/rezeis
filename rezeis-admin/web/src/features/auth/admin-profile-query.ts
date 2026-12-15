import { getMeApi } from './auth-api'

// Shared by the boot probe and AuthProvider. Session changes clear the client.
export function adminProfileQuery() {
  return {
    queryKey: ['auth-me'],
    queryFn: getMeApi,
    retry: false,
    staleTime: 5 * 60 * 1000,
  }
}
