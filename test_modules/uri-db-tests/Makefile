include ../../variables.mk

all:		build

prepare:
	$(MAKE) -C ../.. $@

build:		prepare
	pnpm exec tsc --build

clean:
	rm -rf build coverage

distclean:	clean
	rm -rf node_modules

.PHONY:		all prepare build clean distclean
