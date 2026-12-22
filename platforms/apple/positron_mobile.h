#ifndef POSITRON_MOBILE_H
#define POSITRON_MOBILE_H

#ifdef __cplusplus
extern "C" {
#endif

typedef struct PositronMobileRuntime PositronMobileRuntime;

/** Creates a shared Protocol v2 mobile runtime ("android" or "ios"). */
PositronMobileRuntime *positron_mobile_create(const char *platform, const char *home_dir);

/** Evaluates a single Protocol v2 JSON request for `origin` and returns a UTF-8 JSON response. */
char *positron_mobile_handle_json(
    PositronMobileRuntime *rt,
    const char *origin,
    const char *request_json
);

/** Frees a UTF-8 JSON string returned by `positron_mobile_handle_json`. */
void positron_mobile_free_string(char *ptr);

/** Destroys a runtime instance created by `positron_mobile_create`. */
void positron_mobile_destroy(PositronMobileRuntime *rt);

#ifdef __cplusplus
}
#endif

#endif /* POSITRON_MOBILE_H */
