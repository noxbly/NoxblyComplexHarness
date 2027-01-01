package com.ex.shop.order;

import com.ex.shop.payment.PaymentClient;
import org.springframework.stereotype.Service;

@Service
public class OrderService {
    private final PaymentClient payment;
    public OrderService(PaymentClient payment) { this.payment = payment; }

    public long placeOrder(String item, int qty, long price) {
        long total = price * qty;
        payment.charge(total);
        return total;
    }
}
