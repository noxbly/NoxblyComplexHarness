package com.ex.shop.order;

import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/orders")
public class OrderController {
    private final OrderService orders;
    public OrderController(OrderService orders) { this.orders = orders; }

    @PostMapping
    public long create(@RequestParam String item, @RequestParam int qty, @RequestParam long price) {
        return orders.placeOrder(item, qty, price);
    }
}
