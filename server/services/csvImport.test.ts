import { describe, expect, it } from 'vitest';
import { AppHttpError } from '../middleware/auth';
import { buildOrdersCsvTemplate, parseOrdersCsv } from './csvImport';

describe('csvImport service', () => {
  it('parses the generated CSV template cleanly when all brands are allowed', () => {
    const tpl = buildOrdersCsvTemplate();
    expect(tpl.content.startsWith('\ufeff')).toBe(true);
    const parsed = parseOrdersCsv(tpl.content, {
      maxRows: 100,
      allowedBrands: ['GAC_AION', 'GAC_TRUMPCHI'],
      isAdmin: false,
    });
    expect(parsed).toHaveLength(2);
    expect(parsed[0].brandCode).toBe('GAC_AION');
    expect(parsed[1].brandCode).toBe('GAC_TRUMPCHI');
    expect(parsed[1].units[0].isHazmat).toBe(true);
  });

  it('rejects missing required columns and provides Chinese row-level validation errors', () => {
    expect(() =>
      parseOrdersCsv('order_no,brand_code\nORD-1,GAC_AION', {
        maxRows: 100,
        allowedBrands: ['GAC_AION'],
        isAdmin: true,
      }),
    ).toThrow(/缺少必填列/);

    const badRowCsv = [
      'order_no,brand_code,kd_mode,dest_country,unit_code,unit_name,length_mm,width_mm,height_mm,gross_weight_kg,bearing_level',
      'ORD-1,GAC_AION,XYZ,TH,PLT-1,电机,50,1000,800,-5,Z',
    ].join('\n');

    try {
      parseOrdersCsv(badRowCsv, {
        maxRows: 100,
        allowedBrands: ['GAC_AION'],
        isAdmin: true,
      });
      expect.unreachable('should fail');
    } catch (err) {
      expect(err).toBeInstanceOf(AppHttpError);
      const httpErr = err as AppHttpError;
      expect(httpErr.statusCode).toBe(400);
      expect(httpErr.message).toContain('第 2 行');
    }
  });

  it('enforces dynamic maxRows and brand authorization', () => {
    const tpl = buildOrdersCsvTemplate();

    expect(() =>
      parseOrdersCsv(tpl.content, {
        maxRows: 1,
        allowedBrands: ['GAC_AION', 'GAC_TRUMPCHI'],
        isAdmin: true,
      }),
    ).toThrow(/超过系统上限（1 行）/);

    try {
      parseOrdersCsv(tpl.content, {
        maxRows: 100,
        allowedBrands: ['GAC_AION'],
        isAdmin: false,
      });
      expect.unreachable('should throw 403');
    } catch (err) {
      expect(err).toBeInstanceOf(AppHttpError);
      expect((err as AppHttpError).statusCode).toBe(403);
    }
  });
});
