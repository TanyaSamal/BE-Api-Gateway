export const ApiTags = () => () => {};
export const ApiOperation = () => () => {};
export const ApiResponse = () => () => {};
export const ApiProperty = () => () => {};
export const ApiParam = () => () => {};
export const ApiQuery = () => () => {};
export const ApiBearerAuth = () => () => {};
export const ApiBody = () => () => {};
export const ApiConsumes = () => () => {};
export const ApiHeader = () => () => {};
export const ApiSecurity = () => () => {};
export const DocumentBuilder = class {
  setTitle() {
    return this;
  }
  setDescription() {
    return this;
  }
  setVersion() {
    return this;
  }
  addTag() {
    return this;
  }
  addBearerAuth() {
    return this;
  }
  addApiKey() {
    return this;
  }
  build() {
    return {};
  }
};
export const SwaggerModule = {
  createDocument: () => ({}),
  setup: () => {},
};
