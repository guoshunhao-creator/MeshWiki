import { describe, expect, it } from 'vitest';
import { matchBlockedDomain, normalizeDomain, siteDomain } from '../src/privacy';

describe('normalizeDomain', () => {
  it('接受域名或网址，去掉协议、路径、端口、www. 与 *.', () => {
    expect(normalizeDomain('Bank.com')).toBe('bank.com');
    expect(normalizeDomain('https://www.bank.com/login?a=1')).toBe('bank.com');
    expect(normalizeDomain('*.corp.example.com')).toBe('corp.example.com');
    expect(normalizeDomain('intranet.local:8080/x')).toBe('intranet.local');
    expect(normalizeDomain('192.168.1.10')).toBe('192.168.1.10');
    expect(normalizeDomain('localhost')).toBe('localhost');
  });

  it('无效输入返回 null', () => {
    expect(normalizeDomain('')).toBeNull();
    expect(normalizeDomain('not a domain')).toBeNull();
    expect(normalizeDomain('bank')).toBeNull();
  });
});

describe('matchBlockedDomain', () => {
  it('匹配域名本身与子域名，不误伤相似域名', () => {
    const list = ['bank.com', 'chatgpt.com'];
    expect(matchBlockedDomain('https://bank.com/a', list)).toBe('bank.com');
    expect(matchBlockedDomain('https://www.bank.com/a', list)).toBe('bank.com');
    expect(matchBlockedDomain('https://a.b.bank.com/', list)).toBe('bank.com');
    expect(matchBlockedDomain('https://mybank.com/', list)).toBeNull();
    expect(matchBlockedDomain('https://chatgpt.com/c/123', list)).toBe('chatgpt.com');
    expect(matchBlockedDomain('not a url', list)).toBeNull();
    expect(matchBlockedDomain('https://bank.com/', [])).toBeNull();
  });
});

describe('siteDomain', () => {
  it('只对网页返回域名', () => {
    expect(siteDomain('https://www.github.com/o/r')).toBe('github.com');
    expect(siteDomain('chrome://extensions')).toBeNull();
  });
});
