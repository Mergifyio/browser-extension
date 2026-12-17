
APPLE_TEAM_ID=995U2925WN
VERSION_DEFAULT = dev
DEV_VERSION = 999.0.0
GITHUB_DOMAIN_DEFAULT = github.com
MERGIFY_DOMAIN_DEFAULT = dashboard.mergify.com
BROWSER_INSTALLATION_TEMPLATE = unknown-browser

VERSION ?= $(VERSION_DEFAULT)
GITHUB_DOMAIN ?= $(GITHUB_DOMAIN_DEFAULT)
MERGIFY_DOMAIN ?= $(MERGIFY_DOMAIN_DEFAULT)

TARGETS = mergify-firefox-$(VERSION).zip mergify-chrome-$(VERSION).zip mergify-safari-$(VERSION).pkg
DEV_TARGETS = dev dev-build dev-watch dev-clean

# What a zip holds besides mergify.js, the bundle esbuild builds.
EXTENSION_FILES = manifest.json icon-128.png icon-48.png sendInstallState.js

# esbuild comes from node_modules, which `npm ci` fills at the version
# package-lock.json pins. The guard below only checks that the binary
# exists, not its version: a node_modules left by an older install
# builds with whatever esbuild it holds, so run `npm ci` after pulling.
# Never `npx esbuild`: without node_modules, npx would fetch whatever
# version the registry serves and run its install script, which in the
# release job happens next to the unlocked signing keychain.
ESBUILD = node_modules/.bin/esbuild

.PHONY: all
all: $(TARGETS)
	@ls -la $(TARGETS)

.PHONY: zips
zips: mergify-firefox-$(VERSION).zip mergify-chrome-$(VERSION).zip mergify-safariTMP-$(VERSION).zip ## Build the zips, the Safari one for safari-pkg

# The release builds the zips in a job that holds no credential, then
# packages the Safari one in the job that holds the Apple identity and
# runs no npm code: that zip is taken as it is, never rebuilt. Taken so,
# it counts as old, and a pkg left from an earlier build as up to date.
.PHONY: safari-pkg
safari-pkg: ## Package the Safari zip of `make zips` as the pkg, without rebuilding it
	@test -f mergify-safariTMP-$(VERSION).zip || { echo "error: mergify-safariTMP-$(VERSION).zip not found; run 'make zips' first" >&2; exit 1; }
	rm -f mergify-safari-$(VERSION).pkg
	$(MAKE) --assume-old=mergify-safariTMP-$(VERSION).zip mergify-safari-$(VERSION).pkg

.PHONY: help
help: ## Show this help.
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "%-15s %s\n", $$1, $$2}'

.PHONY: firefox
firefox: ## Build Firefox extension

.PHONY: chrome
chrome: ## Build Chrome extension

.PHONY: safari
safari: ## Build Safari extension

.PHONY: safariTMP
safariTMP:

# Development targets
.PHONY: dev
dev: ## Create development build and start watching for changes
	@echo "Starting development mode via npm..."
	npm start

.PHONY: dev-build
dev-build: | $(ESBUILD) ## Build development folder only (no watch)
	@echo "* Creating development build..."
	rm -rf dev-build
	mkdir -p dev-build
	cp $(addprefix src/,$(EXTENSION_FILES)) dev-build/
	$(ESBUILD) src/mergify.js --bundle --format=iife --target=es2020 --outfile=dev-build/mergify.js
	gsed -i \
		-e 's/window\.__MERGIFY_DEBUG__ ?? (window\.__MERGIFY_DEBUG__ = false)/window.__MERGIFY_DEBUG__ ?? (window.__MERGIFY_DEBUG__ = true)/g' \
		-e 's/#VERSION#/$(DEV_VERSION)/g' \
		-e 's/$(GITHUB_DOMAIN_DEFAULT)/$(GITHUB_DOMAIN)/g' \
		-e 's/$(MERGIFY_DOMAIN_DEFAULT)/$(MERGIFY_DOMAIN)/g' \
		-e "s/$(BROWSER_INSTALLATION_TEMPLATE)/chrome/g" \
		dev-build/mergify.js dev-build/manifest.json dev-build/sendInstallState.js
	@echo "Development build created in ./dev-build/"

.PHONY: dev-watch
dev-watch: ## Start watching for changes (build must exist)
	@echo "Starting file watcher via npm..."
	npm run dev:watch

.PHONY: dev-clean
dev-clean: ## Clean development build
	rm -rf dev-build
	@echo "Development build cleaned"


mergify-%-${VERSION}.zip: % | $(ESBUILD)
	@echo "* Building $@..."
	rm -rf build $@
	mkdir -p build
	cp $(addprefix src/,$(EXTENSION_FILES)) build/
	$(ESBUILD) src/mergify.js --bundle --format=iife --target=es2020 --outfile=build/mergify.js
	gsed -i \
		-e 's/#VERSION#/$(VERSION)/g' \
		-e 's/$(GITHUB_DOMAIN_DEFAULT)/$(GITHUB_DOMAIN)/g' \
		-e 's/$(MERGIFY_DOMAIN_DEFAULT)/$(MERGIFY_DOMAIN)/g' \
		-e "s/$(BROWSER_INSTALLATION_TEMPLATE)/$</g" \
		build/mergify.js build/manifest.json build/sendInstallState.js
	cd build ; zip ../$@ *
	rm -rf build
	@echo

$(ESBUILD):
	@echo "error: $(ESBUILD) not found; run 'npm ci' first" >&2
	@exit 1

APPLE_APP_NAME=mergify-safari

# The oldest macOS the Safari app and its extension run on. Passed to
# xcodebuild on the command line, which overrides every target's own
# setting: the converter gives the app target the SDK's version, so
# without it the app's minimum would follow whichever Xcode builds it.
MACOS_DEPLOYMENT_TARGET = 10.14

# In a release, the job that built the zip ran npm code, and what the zip
# holds is signed as Mergify. A symbolic link in it would carry a file of
# the signing runner, its keychain included, into the signed app: take
# regular files named as the extension's only.
mergify-safari-${VERSION}.pkg: mergify-safariTMP-$(VERSION).zip
	rm -rf safari
	mkdir -p safari/src
	(cd safari/src && unzip ../../$<)
	@cd safari/src \
		&& test "$$(find . -mindepth 1 | LC_ALL=C sort)" = "$$(printf './%s\n' $(EXTENSION_FILES) mergify.js | LC_ALL=C sort)" \
		&& test -z "$$(find . -mindepth 1 ! -type f)" \
		|| { echo "error: $< must hold the extension's files only, each a regular file" >&2; exit 1; }
	xcrun safari-web-extension-converter \
		--no-prompt \
		--force \
		--copy-resources \
		--macos-only \
		--no-open \
		--app-name $(APPLE_APP_NAME) \
		--bundle-identifier com.mergify.$(APPLE_APP_NAME) \
		--project-location safari \
	    safari/src

	cd safari/mergify-safari && xcrun agvtool new-marketing-version $(VERSION)

	PLIST="safari/$(APPLE_APP_NAME)/$(APPLE_APP_NAME).app/Contents/Info.plist"

	/usr/libexec/PlistBuddy -c "Add :LSApplicationCategoryType string public.app-category.developer-tools" "$PLIST" || \
	/usr/libexec/PlistBuddy -c "Set :LSApplicationCategoryType public.app-category.developer-tools" "$PLIST"

	/usr/libexec/PlistBuddy -c "Add :LSMinimumSystemVersion string 10.14" "$PLIST" || \
	/usr/libexec/PlistBuddy -c "Set :LSMinimumSystemVersion 10.14" "$PLIST"

ifeq ($(SIGN),1)
	xcodebuild \
		-project safari/$(APPLE_APP_NAME)/$(APPLE_APP_NAME).xcodeproj \
		-scheme $(APPLE_APP_NAME) \
		-configuration Release \
	    -archivePath safari/build.xcarchive \
		-sdk macosx \
		-derivedDataPath safari/build \
	    archive \
		ARCHS="arm64 x86_64" \
		ONLY_ACTIVE_ARCH=NO \
		MACOSX_DEPLOYMENT_TARGET=$(MACOS_DEPLOYMENT_TARGET) \
		CODE_SIGN_STYLE="Manual" \
		CODE_SIGN_IDENTITY="Developer ID Application: Mergify ($(APPLE_TEAM_ID))" \
		DEVELOPMENT_TEAM=$(APPLE_TEAM_ID) \
		OTHER_CODE_SIGN_FLAGS="--deep --timestamp"

	xcodebuild -exportArchive \
	    -archivePath safari/build.xcarchive \
	    -exportOptionsPlist ExportOptions.plist \
	    -exportPath safari/build/export \
		CODE_SIGN_STYLE="Manual" \
		CODE_SIGN_IDENTITY="Developer ID Application: Mergify ($(APPLE_TEAM_ID))" \
		DEVELOPMENT_TEAM=$(APPLE_TEAM_ID) \
		OTHER_CODE_SIGN_FLAGS="--deep --timestamp"

	codesign -vvv --deep --strict \
		 safari/build/export/${APPLE_APP_NAME}.app

	productbuild --component ./safari/build/export/$(APPLE_APP_NAME).app /Applications \
             --sign "Developer ID Installer: Mergify ($(APPLE_TEAM_ID))" \
			 $@
else
	xcodebuild \
		-project safari/$(APPLE_APP_NAME)/$(APPLE_APP_NAME).xcodeproj \
		-scheme $(APPLE_APP_NAME) \
		-configuration Release \
	    -archivePath safari/build.xcarchive \
		-sdk macosx \
		-derivedDataPath safari/build \
	    archive \
		MACOSX_DEPLOYMENT_TARGET=$(MACOS_DEPLOYMENT_TARGET)

	productbuild \
	  --component safari/build.xcarchive/Products/Applications/$(APPLE_APP_NAME).app /Applications \
	  $@

endif

	rm -rf safari $<
	@echo

.PHONY: clean
clean:
	rm -rf build safari mergify-*-*.zip mergify-safari-*.pkg
