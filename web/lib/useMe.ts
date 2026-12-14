'use client';
import { useQuery } from '@tanstack/react-query';
import { api, type Me } from './api';
export const useMe = () => useQuery({ queryKey: ['me'], queryFn: async () => (await api<Me>('/auth/me')).data, staleTime: 60_000 });
