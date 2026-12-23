#ifndef WEBSHARP_MOBILE_H
#define WEBSHARP_MOBILE_H

#ifdef __cplusplus
extern "C" {
#endif

typedef struct WebSharpMobileRuntime WebSharpMobileRuntime;

/** Creates a shared Protocol v2 mobile runtime ("android" or "ios"). */
WebSharpMobileRuntime *websharp_mobile_create(const char *platform, const char *home_dir);

/** Evaluates a single Protocol v2 JSON request for `origin` and returns a UTF-8 JSON response. */
char *websharp_mobile_handle_json(
    WebSharpMobileRuntime *rt,
    const char *origin,
    const char *request_json
);

/** Frees a UTF-8 JSON string returned by `websharp_mobile_handle_json`. */
void websharp_mobile_free_string(char *ptr);

/** Destroys a runtime instance created by `websharp_mobile_create`. */
void websharp_mobile_destroy(WebSharpMobileRuntime *rt);

#ifdef __cplusplus
}
#endif

#endif /* WEBSHARP_MOBILE_H */
