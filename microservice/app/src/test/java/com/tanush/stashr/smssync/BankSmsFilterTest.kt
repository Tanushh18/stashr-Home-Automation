package com.tanush.stashr.smssync

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BankSmsFilterTest {
    @Test fun matchesFederalBankSenderAndMessageCaseInsensitively() {
        assertTrue(BankSmsFilter.matches("FDRLBNK", "Your account was debited"))
        assertTrue(BankSmsFilter.matches("VK-FEDBNK", "Transaction alert"))
        assertTrue(BankSmsFilter.matches("BANK", "Federal Bank: Rs. 250 debited"))
    }

    @Test fun ignoresUnrelatedAndOtpMessages() {
        assertFalse(BankSmsFilter.matches("JIO", "Your recharge is successful"))
        assertFalse(BankSmsFilter.matches("HDFCBK", "Your account statement is ready"))
        assertFalse(BankSmsFilter.matches("FEDBNK", "Your Federal Bank OTP is 123456"))
        assertFalse(BankSmsFilter.matches("FDRLBNK", "One-time password 123456"))
        assertFalse(BankSmsFilter.matches(null, null))
    }
}
