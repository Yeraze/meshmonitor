import { describe, it, expect } from 'vitest';
import { isValidWebAllowedOrigin } from './webAllowedOrigin.js';

describe('isValidWebAllowedOrigin', () => {
  it.each(['', 'http://192.168.1.10:8080', 'https://mesh.example.org', 'https://mesh.example.org/', 'http://[fd00::1]:80'])(
    'accepts %j', (v) => expect(isValidWebAllowedOrigin(v)).toBe(true));
  it.each(['mesh.example.org', 'ftp://host', 'http://host/path', 'http://a b', 'http://u@host', 'http://host:99999', `http://${'a'.repeat(58)}`, 5, null])(
    'refuses %j', (v) => expect(isValidWebAllowedOrigin(v)).toBe(false));
});
