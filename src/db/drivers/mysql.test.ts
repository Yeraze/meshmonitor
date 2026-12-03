import { describe, it, expect } from 'vitest';
import { mysqlConnectionSecurityOptions, parseMySQLUrl } from './mysql.js';

describe('mysqlConnectionSecurityOptions', () => {
  it('fetches the RSA key by default, as mysql2 < 3.25 did', () => {
    expect(mysqlConnectionSecurityOptions('mysql://u:p@db:3306/mm')).toEqual({ allowPublicKeyRetrieval: true });
  });

  it('lets the URL refuse key retrieval', () => {
    expect(mysqlConnectionSecurityOptions('mysql://u:p@db/mm?allowPublicKeyRetrieval=false').allowPublicKeyRetrieval).toBe(false);
    expect(mysqlConnectionSecurityOptions('mysql://u:p@db/mm?allowPublicKeyRetrieval=FALSE').allowPublicKeyRetrieval).toBe(false);
  });

  it('turns on verified TLS with ssl=true', () => {
    expect(mysqlConnectionSecurityOptions('mysql://u:p@db/mm?ssl=true').ssl).toEqual({ rejectUnauthorized: true });
    expect(mysqlConnectionSecurityOptions('mariadb://u:p@db/mm?ssl=1').ssl).toEqual({ rejectUnauthorized: true });
  });

  it('turns on unverified TLS with ssl=skip-verify', () => {
    expect(mysqlConnectionSecurityOptions('mysql://u:p@db/mm?ssl=skip-verify&allowPublicKeyRetrieval=false')).toEqual({
      allowPublicKeyRetrieval: false,
      ssl: { rejectUnauthorized: false },
    });
  });

  it('leaves TLS off for ssl=false or an unknown value', () => {
    expect(mysqlConnectionSecurityOptions('mysql://u:p@db/mm?ssl=false').ssl).toBeUndefined();
    expect(mysqlConnectionSecurityOptions('mysql://u:p@db/mm?ssl=maybe').ssl).toBeUndefined();
  });

  it('falls back to the default for an unparseable URL', () => {
    expect(mysqlConnectionSecurityOptions('not a url')).toEqual({ allowPublicKeyRetrieval: true });
  });

  it('keeps query parameters out of the database name', () => {
    expect(parseMySQLUrl('mysql://u:p@db:3306/mm?ssl=true')?.database).toBe('mm');
  });
});
