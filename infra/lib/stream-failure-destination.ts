import {
  Stack,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_event_sources as sources,
  aws_s3 as s3,
} from "aws-cdk-lib";

export class StreamFailureDestination extends sources.S3OnFailureDestination {
  constructor(private readonly destinationBucket: s3.IBucket) {
    super(destinationBucket);
  }

  override bind(
    mapping: lambda.IEventSourceMapping,
    handler: lambda.IFunction,
  ): lambda.DlqDestinationConfig {
    const options = {
      grantee: handler,
      conditions: {
        StringEquals: {
          "s3:ResourceAccount": Stack.of(this.destinationBucket).account,
        },
      },
    };
    iam.Grant.addToPrincipal({
      ...options,
      actions: ["s3:ListBucket"],
      resourceArns: [this.destinationBucket.bucketArn],
    }).applyBefore(mapping);
    iam.Grant.addToPrincipal({
      ...options,
      actions: ["s3:PutObject"],
      resourceArns: [this.destinationBucket.arnForObjects("*")],
    }).applyBefore(mapping);
    return { destination: this.destinationBucket.bucketArn };
  }
}
