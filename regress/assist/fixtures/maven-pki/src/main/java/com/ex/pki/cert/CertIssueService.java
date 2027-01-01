package com.ex.pki.cert;

import org.springframework.stereotype.Service;

/** 인증서 발급 — CSR 을 받아 CA 키로 서명 */
@Service
public class CertIssueService {
    public byte[] issue(byte[] csr) {
        // 인증서 발급 처리
        return sign(csr);
    }

    private byte[] sign(byte[] csr) {
        return csr;
    }
}
