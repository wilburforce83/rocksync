{
  "targets": [{
    "target_name": "rocksync_commit",
    "sources": ["commit.cc"],
    "conditions": [
      ["OS=='mac'", {
        "libraries": ["-framework DiskArbitration", "-framework CoreFoundation"]
      }]
    ],
    "include_dirs": ["<!@(node -p \"require('node-addon-api').include\")"],
    "defines": ["NAPI_DISABLE_CPP_EXCEPTIONS", "NAPI_VERSION=8"]
  }]
}
