/**
 * The payment providers (step 15 sections 4.2 to 4.4; F8-09, F8-10). Everything we ask of one is in
 * `PaymentProvider`, in our own words; Razorpay is behind it, for rupees and, with its international
 * payments, for dollars and pounds (FD-09). The worker alone holds the keys. A provider's word is read from
 * the provider, never from a browser that comes back from it.
 */
export * from './events';
export * from './provider';
export { razorpay, type RazorpayKeys } from './razorpay';
