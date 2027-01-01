package com.ex.shop.payment;

import org.springframework.stereotype.Component;

@Component
public class PaymentClient {
    /** 결제 요청을 PG 로 보냄 */
    public void charge(long amount) {
        // PG API 호출
    }
}
