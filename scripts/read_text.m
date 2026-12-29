// Offline Apple Vision. Input is a normalized PNG via stdin. Output is text JSON
// or one coverage byte per pixel for an unambiguous foreground. No filenames.
#import <Foundation/Foundation.h>
#import <Vision/Vision.h>

static int foreground(void) {
    NSData *data = NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    if (!data.length || data.length > 20 * 1024 * 1024) return 2;
    VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithData:data options:@{}];
    VNGenerateForegroundInstanceMaskRequest *request = [[VNGenerateForegroundInstanceMaskRequest alloc] init];
    NSError *error = nil;
    if (![handler performRequests:@[request] error:&error]) return 3;
    VNInstanceMaskObservation *observation = request.results.firstObject;
    if (!observation || observation.allInstances.count != 1) return 6;
    CVPixelBufferRef mask = [observation generateScaledMaskForImageForInstances:observation.allInstances
                                  fromRequestHandler:handler error:&error];
    if (!mask) return 7;
    const size_t w = CVPixelBufferGetWidth(mask), h = CVPixelBufferGetHeight(mask);
    const OSType format = CVPixelBufferGetPixelFormatType(mask);
    if (w < 2 || h < 2 || w > 2000 || h > 2000 ||
        (format != kCVPixelFormatType_OneComponent32Float && format != kCVPixelFormatType_OneComponent8) ||
        CVPixelBufferLockBaseAddress(mask, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) {
        CVPixelBufferRelease(mask);
        return 8;
    }
    NSMutableData *output = [NSMutableData dataWithLength:w*h];
    uint8_t *dest = output.mutableBytes;
    const uint8_t *src = CVPixelBufferGetBaseAddress(mask);
    const size_t stride = CVPixelBufferGetBytesPerRow(mask);
    for (size_t y = 0; y < h; ++y) {
        const uint8_t *row = src + y*stride;
        if (format == kCVPixelFormatType_OneComponent8) memcpy(dest+y*w, row, w);
        else {
            const float *pixels = (const float *)row;
            for (size_t x = 0; x < w; ++x)
                dest[y*w+x] = (uint8_t)lroundf(255.0f * fminf(1, fmaxf(0, pixels[x])));
        }
    }
    CVPixelBufferUnlockBaseAddress(mask, kCVPixelBufferLock_ReadOnly);
    CVPixelBufferRelease(mask);
    [NSFileHandle.fileHandleWithStandardOutput writeData:output];
    return 0;
}

static int recognize(NSString *language) {
    NSData *image = NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    if (!image.length) return 2;
    VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc] init];
    request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
    request.usesLanguageCorrection = NO;  // Keep SKUs, dimensions and price spellings intact.
    request.minimumTextHeight = 0.009;
    request.recognitionLanguages = [language isEqualToString:@"en-US"]
        ? @[@"en-US"] : @[language, @"en-US"];
    VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithData:image options:@{}];
    NSError *error = nil;
    if (![handler performRequests:@[request] error:&error]) return 3;
    NSMutableArray *lines = [NSMutableArray array];
    for (VNRecognizedTextObservation *observation in request.results) {
        VNRecognizedText *best = [observation topCandidates:1].firstObject;
        if (!best.string.length) continue;
        CGRect rect = CGRectIntersection(observation.boundingBox, CGRectMake(0, 0, 1, 1));
        if (CGRectIsNull(rect) || CGRectIsEmpty(rect)) continue;
        [lines addObject:@{
            @"text":best.string, @"confidence":@(best.confidence),
            @"box":@{@"x":@(MAX(0., CGRectGetMinX(rect))), @"y":@(MAX(0., 1.-CGRectGetMaxY(rect))),
                     @"w":@(MIN(1., CGRectGetWidth(rect))), @"h":@(MIN(1., CGRectGetHeight(rect)))}
        }];
        if (lines.count >= 160) break;
    }
    NSData *json = [NSJSONSerialization dataWithJSONObject:lines options:0 error:&error];
    if (!json) return 4;
    [NSFileHandle.fileHandleWithStandardOutput writeData:json];
    return 0;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        @try {
            if (argc == 2 && !strcmp(argv[1], "--foreground")) return foreground();
            return recognize(argc == 2 ? [NSString stringWithUTF8String:argv[1]] : @"zh-Hans");
        } @catch (NSException *exception) {
            return 5;
        }
    }
}
